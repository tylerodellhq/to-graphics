// TO Graphics: the template library.
// Reads the .mogrt files in Premiere's own local templates folder (the one the Essential Graphics
// panel calls "Local Templates"), so Premiere's built-in templates never show here.
// Everything the panel knows about each template (client, types, hidden, favourite, preview
// frame) is kept in "<templates folder>/.to-graphics/library.json", next to the templates
// themselves, so it survives plugin updates and reinstalls. Previews live in ".to-graphics/thumbs".

(function () {
  const ppro = require("premierepro");
  const { storage } = require("uxp");
  const lfs = storage.localFileSystem;
  const fflate = window.fflate || require("./lib/fflate.js");

  const DATA_DIR = ".to-graphics";
  const LIB_FILE = "library.json";

  // ---------- paths ----------
  // A folder or file as file: URLs UXP will accept, on Mac and Windows alike (same as HQ).
  function fileUrls(dir) {
    const fwd = String(dir).replace(/\\/g, "/");
    const esc = (p) => encodeURI(p).replace(/#/g, "%23").replace(/\?/g, "%3F");
    if (/^[A-Za-z]:\//.test(fwd)) return ["file:/" + fwd, "file:///" + fwd, "file:/" + esc(fwd), "file:///" + esc(fwd)];
    if (fwd.startsWith("//")) return ["file:" + fwd, "file:" + esc(fwd), "file:////" + fwd.slice(2)];
    return ["file:" + fwd, "file://" + fwd, "file:" + esc(fwd), "file://" + esc(fwd)];
  }
  async function entryAt(path) {
    for (const url of fileUrls(path)) {
      try { const e = await lfs.getEntryWithUrl(url); if (e) return e; } catch (e) {}
    }
    return null;
  }
  async function subFolder(folder, name) {
    try { const e = await folder.getEntry(name); if (e && e.isFolder) return e; } catch (e) {}
    return folder.createFolder(name);
  }

  // Premiere's local templates folder. Premiere tells us where it is; if it doesn't, the
  // standard places on Mac and Windows.
  let root = null, rootPath = "";
  async function templatesFolder() {
    if (root) return root;
    const tries = [];
    try { const p = await ppro.SequenceEditor.getInstalledMogrtPath(); if (p) tries.push(String(p)); } catch (e) {}
    try {
      const home = require("os").homedir();
      tries.push(home + "/Library/Application Support/Adobe/Common/Motion Graphics Templates");
      tries.push(home + "\\AppData\\Roaming\\Adobe\\Common\\Motion Graphics Templates");
    } catch (e) {}
    for (const p of tries) {
      const e = await entryAt(p.replace(/[\/\\]+$/, ""));
      if (e && e.isFolder) { root = e; rootPath = e.nativePath || p; return root; }
    }
    throw new Error("Couldn't find Premiere's local templates folder.");
  }
  async function dataFolder() { return subFolder(await templatesFolder(), DATA_DIR); }
  async function thumbsFolder() { return subFolder(await dataFolder(), "thumbs"); }

  // ---------- reading a .mogrt ----------
  // A .mogrt is a zip. definition.json says its name, frame size, length and controls.
  // project.aegraphic is the After Effects side; Captioneer templates mention Captioneer in it.
  const str = (o) => (o && o.strDB && o.strDB[0] && o.strDB[0].str) || "";
  function readMogrt(buf) {
    const bytes = new Uint8Array(buf);
    const files = fflate.unzipSync(bytes, {
      filter: (f) => f.name === "definition.json" || (f.name === "project.aegraphic" && f.originalSize < 8e6),
    });
    const out = { name: "", w: 0, h: 0, dur: 0, app: "", controls: [], captioneer: false, tags: [] };
    if (files["definition.json"]) {
      const text = fflate.strFromU8(files["definition.json"]);
      if (/captioneer/i.test(text)) out.captioneer = true;
      try {
        const d = JSON.parse(text);
        out.name = d.capsuleName || str(d.capsuleNameLocalized) || "";
        out.app = d.authorApp || "";
        out.tags = Array.isArray(d.capsuleTags) ? d.capsuleTags.map(String) : [];
        out.controls = (d.clientControls || []).map((c) => str(c.uiName)).filter(Boolean);
        const loc = d.sourceInfoLocalized || {};
        const src = loc.en_US || loc[Object.keys(loc)[0]] || {};
        const fs = src.framesize && src.framesize.size;
        if (fs) { out.w = Math.round(fs.x) || 0; out.h = Math.round(fs.y) || 0; }
        const du = src.duration;
        if (du && du.scale) out.dur = du.value / du.scale;
      } catch (e) {}
    }
    if (!out.captioneer && files["project.aegraphic"]) {
      // Search the bytes for "captioneer" without decoding the whole file as text.
      const a = files["project.aegraphic"], pat = "captioneer";
      outer: for (let i = 0; i < a.length - pat.length; i++) {
        const c = a[i] | 32;
        if (c !== 99) continue;
        for (let j = 1; j < pat.length; j++) if ((a[i + j] | 32) !== pat.charCodeAt(j)) continue outer;
        out.captioneer = true; break;
      }
    }
    return out;
  }

  // ---------- guessing client + type from the name ----------
  // "AC Intro Card – ONE" -> prefix "AC". Only short ALL-CAPS first words count as a prefix.
  function prefixOf(name) {
    const m = /^([A-Z0-9&]{2,5})[\s_\-–]/.exec(String(name).trim());
    return m ? m[1] : "";
  }
  const TYPES = [
    ["Captions", /caption|subtitle|\bsubs?\b/i],
    ["Intro card", /intro|opener|title card/i],
    ["End card", /closing|end ?card|outro|out now/i],
    ["Lower third", /lower ?third|name ?tag|\bl3\b/i],
    ["Location", /location|map|pin/i],
    ["Counter", /counter|count\b|ticker/i],
    ["Transition", /transition|wipe|swipe|whoosh/i],
    ["Pop-up", /pop ?up|notification|incoming|active call|toggle|bubble/i],
    ["Player", /player|\bcd\b|vinyl|record/i],
    ["List", /lineup|list|tracklist|credits/i],
    ["Logo", /logo|bug|watermark/i],
  ];
  const TYPE_NAMES = TYPES.map((t) => t[0]).concat(["Text", "Other"]);
  function guessTypes(name, info) {
    const found = TYPES.filter(([, re]) => re.test(name)).map((t) => t[0]);
    if (info && info.captioneer && !found.includes("Captions")) found.unshift("Captions");
    return found.slice(0, 2);
  }

  // ---------- the library ----------
  // gone: what the panel knew about templates whose file has disappeared, kept for a month so a
  // file that comes back (After Effects replacing it, a restore) keeps its client and favourite.
  const lib = { clients: [], items: {}, prefs: {}, gone: {} };
  const SPARE_FILE = "library.latest.json", BACKUPS = 5, GONE_KEEP = 30 * 864e5;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let saveTimer = null, loaded = false, saving = Promise.resolve();
  const asText = () => JSON.stringify({ v: 1, clients: lib.clients, items: lib.items, prefs: lib.prefs, gone: lib.gone }, null, 1);

  // Reads library.json. If it's there but can't be read, the spare copy and then the daily backups
  // are tried. If none work this throws, and nothing is saved, so a bad read never wipes anything.
  async function load() {
    const folder = await dataFolder();
    const files = await folder.getEntries();   // throws if the folder can't be read: not a first run
    const named = (n) => files.find((f) => f.name === n);
    const backups = [];
    for (const f of files) if (/^library\.backup-\d+\.json$/.test(f.name)) backups.push({ f, at: (await stamp(f)).mtime });
    backups.sort((x, y) => y.at - x.at);
    const tries = [named(LIB_FILE), named(SPARE_FILE), ...backups.map((x) => x.f)].filter(Boolean);
    if (!tries.length) { loaded = true; return; }   // a real first run
    for (const f of tries) {
      for (let i = 0; i < 3; i++) {
        try {
          const text = await f.read(), j = JSON.parse(text);
          if (!j || typeof j !== "object" || !j.items || typeof j.items !== "object") throw new Error("not a library");
          lib.clients = Array.isArray(j.clients) ? j.clients : [];
          lib.items = j.items;
          lib.prefs = j.prefs && typeof j.prefs === "object" ? j.prefs : {};
          lib.gone = j.gone && typeof j.gone === "object" ? j.gone : {};
          loaded = true;
          await backUp(folder, text);
          return;
        } catch (e) { await wait(150); }
      }
    }
    throw new Error("Couldn't read your saved clients and favourites. Nothing has been changed.");
  }
  // One backup per day of use, going round five slots.
  async function backUp(folder, text) {
    try {
      const f = await folder.createFile(`library.backup-${Math.floor(Date.now() / 864e5) % BACKUPS}.json`, { overwrite: true });
      await f.write(text);
    } catch (e) { console.log("TO Graphics: couldn't back up library", e); }
  }
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }
  // The spare is written first, so there is always one complete copy if a write is cut short.
  function saveNow() {
    clearTimeout(saveTimer);
    if (!loaded) return saving;
    saving = saving.then(async () => {
      try {
        const folder = await dataFolder(), text = asText();
        for (const n of [SPARE_FILE, LIB_FILE]) await (await folder.createFile(n, { overwrite: true })).write(text);
      } catch (e) { console.log("TO Graphics: couldn't save library", e); }
    });
    return saving;
  }

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function clientById(id) { return lib.clients.find((c) => c.id === id) || null; }
  function clientForPrefix(p) {
    if (!p) return null;
    return lib.clients.find((c) => (c.prefixes || []).some((x) => x.toUpperCase() === p.toUpperCase())) || null;
  }
  function addClient(name, prefixes) {
    const c = { id: uid(), name: String(name).trim() || "Client", prefixes: prefixes || [] };
    lib.clients.push(c);
    save();
    return c;
  }
  function renameClient(id, name) { const c = clientById(id); if (c && name.trim()) { c.name = name.trim(); save(); } }
  function removeClient(id) {
    lib.clients = lib.clients.filter((c) => c.id !== id);
    for (const it of Object.values(lib.items)) if (it.client === id) it.client = "";
    save();
  }

  // Every .mogrt under the templates folder (subfolders too), skipping our own data folder.
  async function listFiles(folder, rel, out) {
    // An unreadable folder throws, so its templates are never mistaken for deleted ones.
    for (const e of await folder.getEntries()) {
      if (e.name === DATA_DIR || e.name.startsWith(".")) continue;
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isFolder) await listFiles(e, r, out);
      else if (/\.mogrt$/i.test(e.name)) out.push({ rel: r, entry: e });
    }
    return out;
  }
  async function stamp(entry) {
    try { const m = await entry.getMetadata(); return { mtime: +new Date(m.dateModified), size: m.size }; } catch (e) { return { mtime: 0, size: 0 }; }
  }

  // Scan the folder. Returns what changed since last time: { added: [key], updated: [key], removed: [key] }.
  const entries = new Map();   // key -> file entry
  const missing = new Map();   // key -> when its file was first not there
  const MISSING_FOR = 12000;   // After Effects takes a moment to replace a file: don't forget it straight away
  let scanning = false;
  async function scan() {
    if (scanning || !loaded) return { added: [], updated: [], removed: [] };
    scanning = true;
    const added = [], updated = [], removed = [];
    let learnt = false;
    try {
      const files = await listFiles(await templatesFolder(), "", []);
      const seen = new Set();
      const stamps = [];
      for (let i = 0; i < files.length; i += 12) stamps.push(...await Promise.all(files.slice(i, i + 12).map((f) => stamp(f.entry))));
      for (let i = 0; i < files.length; i++) {
        const { rel, entry } = files[i], st = stamps[i];
        seen.add(rel);
        missing.delete(rel);
        entries.set(rel, entry);
        if (!st.mtime) continue;   // couldn't be read this time
        let it = lib.items[rel];
        // Still being written (e.g. After Effects mid-export): look again next time.
        if (Date.now() - st.mtime < 3000 && (!it || it.mtime !== st.mtime)) continue;
        const back = !it && lib.gone[rel];
        if (back) { it = lib.items[rel] = back; delete it.goneAt; delete lib.gone[rel]; learnt = true; }
        const changed = !it || it.mtime !== st.mtime || it.size !== st.size;
        if (!changed) continue;
        let info = null;
        try { info = readMogrt(await entry.read({ format: storage.formats.binary })); } catch (e) { info = null; }
        const name = (info && info.name) || rel.replace(/^.*\//, "").replace(/\.mogrt$/i, "");
        if (!it) {
          it = lib.items[rel] = { client: "", types: guessTypes(name, info), hidden: false, fav: false, added: Date.now() };
          added.push(rel);
        } else {
          it.updated = Date.now();
          it.thumbFor = 0;   // new version: its preview needs making again
          addAlias(it, name);
          updated.push(rel);
        }
        Object.assign(it, st, {
          name,
          file: rel.replace(/^.*\//, ""),
          w: info ? info.w : 0, h: info ? info.h : 0, dur: info ? info.dur : 0,
          app: info ? info.app : "", controls: info ? info.controls : [],
          captioneer: !!(info && info.captioneer),
        });
        if (info && info.captioneer && !it.types.includes("Captions")) it.types.unshift("Captions");
      }
      const lost = Object.keys(lib.items).filter((rel) => !seen.has(rel));
      // Every template vanishing at once is a folder that isn't there right now, not a clear-out.
      if (files.length || lost.length < 3) {
        for (const rel of lost) {
          if (!missing.has(rel)) { missing.set(rel, Date.now()); continue; }
          if (Date.now() - missing.get(rel) < MISSING_FOR) continue;
          removed.push(rel);
          forget(rel);
        }
      }
      for (const [rel, it] of Object.entries(lib.gone)) if (Date.now() - (it.goneAt || 0) > GONE_KEEP) { delete lib.gone[rel]; await dropThumbs(it); learnt = true; }
      if (added.length) autoSort(added);
      if (added.length || updated.length || removed.length || learnt) save();
    } finally {
      scanning = false;
    }
    return { added, updated, removed };
  }
  function forget(rel) {
    if (lib.items[rel]) lib.gone[rel] = Object.assign(lib.items[rel], { goneAt: Date.now() });
    delete lib.items[rel]; entries.delete(rel); missing.delete(rel);
  }
  async function dropThumbs(it) {
    for (const n of new Set([it.thumb, ...(it.frames || [])].filter(Boolean))) {
      if (Object.values(lib.items).concat(Object.values(lib.gone)).some((x) => x !== it && (x.thumb === n || (x.frames || []).includes(n)))) continue;
      try { await (await (await thumbsFolder()).getEntry(n)).delete(); } catch (e) {}
    }
  }
  // Copies already in projects keep the name the template had when they were added.
  function addAlias(it, newName) {
    if (!it.name || it.name === newName) return;
    it.aliases = [...new Set([...(it.aliases || []), it.name])].filter((n) => n !== newName).slice(-10);
  }

  // New templates get a client from their prefix. A prefix shared by 2+ templates with no
  // client yet becomes a new client (named after the prefix; rename it in the panel).
  function autoSort(keys) {
    const pending = new Map();
    for (const rel of keys) {
      const it = lib.items[rel];
      if (!it || it.client) continue;
      const p = prefixOf(it.name);
      const c = clientForPrefix(p);
      if (c) it.client = c.id;
      else if (p) { if (!pending.has(p)) pending.set(p, []); pending.get(p).push(it); }
    }
    for (const [p, list] of pending) {
      const others = Object.values(lib.items).filter((x) => !x.client && prefixOf(x.name) === p);
      if (others.length < 2) continue;
      const c = addClient(p, [p]);
      for (const x of others) x.client = c.id;
    }
  }

  // ---------- adding / replacing files ----------
  // Copies a picked .mogrt into the templates folder. If one with the same file name or the
  // same template name is already there, `onClash(existingKey)` decides: "replace" | "keep" | null.
  async function addFile(file, onClash) {
    const folder = await templatesFolder();
    let data = await file.read({ format: storage.formats.binary });
    let info = null;
    try { info = readMogrt(data); } catch (e) {}
    const name = (info && info.name) || file.name.replace(/\.mogrt$/i, "");
    const clash = Object.keys(lib.items).find((k) => k.replace(/^.*\//, "").toLowerCase() === file.name.toLowerCase())
      || Object.keys(lib.items).find((k) => (lib.items[k].name || "").toLowerCase() === name.toLowerCase());
    let targetFolder = folder, targetName = file.name;
    if (clash) {
      const choice = await onClash(clash, name);
      if (!choice) return null;
      if (choice === "replace") {
        const e = entries.get(clash);
        if (e) {
          await e.write(named(data, info, lib.items[clash].name), { format: storage.formats.binary });
          return { key: clash, replaced: true };
        }
        targetName = clash.replace(/^.*\//, "");
      } else {
        targetName = await freeName(folder, file.name);
        // Its own name inside too, so Premiere and Update can tell the two apart.
        data = named(data, info, targetName.replace(/\.mogrt$/i, ""));
      }
    }
    const out = await targetFolder.createFile(targetName, { overwrite: true });
    await out.write(data, { format: storage.formats.binary });
    return { key: targetName, replaced: false };
  }
  async function removeFile(key) {
    const e = entries.get(key);
    if (!e) throw new Error("That template's file has gone missing.");
    const bin = await subFolder(await dataFolder(), "removed");
    const data = await e.read({ format: storage.formats.binary });
    const out = await bin.createFile(Date.now() + " " + e.name, { overwrite: true });
    await out.write(data, { format: storage.formats.binary });
    await e.delete();
    forget(key);
    save();
  }
  async function replaceFile(key, file) {
    const e = entries.get(key);
    if (!e) throw new Error("That template's file has gone missing.");
    const data = await file.read({ format: storage.formats.binary });
    let info = null;
    try { info = readMogrt(data); } catch (err) {}
    if (!info) throw new Error("That file isn't a Motion Graphics Template.");
    await e.write(named(data, info, lib.items[key].name), { format: storage.formats.binary });
  }
  // A new version keeps the name the template already has here, so its copies in projects still match.
  function named(data, info, name) {
    if (!info || !name || info.name === name) return data;
    try { return renameBytes(data, name); } catch (e) { return data; }
  }
  // Rename a template: the name inside the .mogrt (what Premiere shows) and the file name.
  // Everything else about it (client, types, preview) carries over.
  function renameBytes(buf, newName) {
    const files = fflate.unzipSync(new Uint8Array(buf));
    if (!files["definition.json"]) throw new Error("This .mogrt has no definition.json");
    const d = JSON.parse(fflate.strFromU8(files["definition.json"]));
    d.capsuleName = newName;
    if (d.capsuleNameLocalized && Array.isArray(d.capsuleNameLocalized.strDB)) for (const x of d.capsuleNameLocalized.strDB) x.str = newName;
    for (const loc of Object.values(d.sourceInfoLocalized || {})) if (loc && typeof loc === "object" && "name" in loc) loc.name = newName;
    const out = {};
    for (const [n, data] of Object.entries(files)) {
      // Video/images are already compressed: store them as they are.
      out[n] = n === "definition.json" ? [fflate.strToU8(JSON.stringify(d)), { level: 6 }] : [data, { level: /\.(mp4|mov|png|jpe?g|gif|webm)$/i.test(n) ? 0 : 6 }];
    }
    const z = fflate.zipSync(out);
    return z.buffer.slice(z.byteOffset, z.byteOffset + z.byteLength);
  }
  async function renameTemplate(key, newName) {
    newName = String(newName || "").trim();
    if (!newName) throw new Error("Type a name first.");
    const e = entries.get(key), it = lib.items[key];
    if (!e || !it) throw new Error("That template's file has gone missing.");
    const safe = newName.replace(/[\/\\:*?"<>|]+/g, "-").replace(/^\.+/, "").slice(0, 120) || "Template";
    const fileName = safe + ".mogrt";
    const slash = key.lastIndexOf("/");
    const dirKey = slash >= 0 ? key.slice(0, slash + 1) : "";
    // Mac and Windows treat "Intro" and "intro" as the same file.
    const sameFile = (dirKey + fileName).toLowerCase() === key.toLowerCase();
    const newKey = sameFile ? key : dirKey + fileName;
    const taken = () => new Error(`There's already a template called ${newName}.`);
    if (!sameFile && Object.keys(lib.items).some((k) => k !== key && k.toLowerCase() === newKey.toLowerCase())) throw taken();
    let folder = await templatesFolder();
    for (const part of dirKey.split("/").filter(Boolean)) folder = await folder.getEntry(part);
    if (!sameFile) {
      let there = null;
      try { there = await folder.getEntry(fileName); } catch (err) {}
      if (there) throw taken();
    }
    const bytes = renameBytes(await e.read({ format: storage.formats.binary }), newName);
    let out = e;
    if (!sameFile) out = await folder.createFile(fileName, { overwrite: false });
    await out.write(bytes, { format: storage.formats.binary });
    if (!sameFile) await e.delete();
    // Same entry, new key + name; stamp it now so the next scan doesn't treat it as a new version.
    // An out-of-date preview stays marked as out of date.
    const fresh = it.thumbFor === it.mtime;
    delete lib.items[key]; entries.delete(key);
    addAlias(it, newName);
    Object.assign(it, await stamp(out), { name: newName, file: newKey.replace(/^.*\//, "") });
    it.thumbFor = fresh ? it.mtime : 0;
    lib.items[newKey] = it; entries.set(newKey, out);
    save();
    return newKey;
  }

  async function freeName(folder, name) {
    const base = name.replace(/\.mogrt$/i, "");
    for (let i = 2; i < 100; i++) {
      const n = `${base} ${i}.mogrt`;
      try { await folder.getEntry(n); } catch (e) { return n; }
    }
    return `${base} ${Date.now()}.mogrt`;
  }
  // Full path of a template on disk, for Premiere.
  function pathOf(key) {
    const e = entries.get(key);
    if (e && e.nativePath) return e.nativePath;
    return rootPath.replace(/[\/\\]+$/, "") + "/" + key;
  }

  // ---------- shapes ----------
  function shapeOf(it) {
    if (!it || !it.w || !it.h) return { tag: "", ratio: 16 / 9, vertical: false };
    const r = it.w / it.h;
    const near = (x) => Math.abs(r - x) < 0.03;
    const tag = near(9 / 16) ? "9:16" : near(4 / 5) ? "4:5" : near(1) ? "1:1" : near(16 / 9) ? "16:9" : near(4 / 3) ? "4:3" : `${it.w}×${it.h}`;
    return { tag, ratio: r, vertical: r < 0.95 };
  }

  window.TOLib = {
    lib, load, save, saveNow, scan, entries, pathOf, templatesFolder, dataFolder, thumbsFolder, dropThumbs, uid, entryAt,
    addFile, replaceFile, removeFile, renameTemplate, addClient, renameClient, removeClient, clientById, prefixOf, TYPE_NAMES, shapeOf,
    get rootPath() { return rootPath; },
  };
})();
