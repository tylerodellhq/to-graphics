// TO Graphics: Premiere Pro UXP panel. A better Graphics Templates panel for Tyler's .mogrts:
// sorted by client, filtered by type, real previews at the right shape, Captioneer and
// hidden templates kept out of the way, and new versions swapped into the timeline.
// Files: library.js (templates folder + library.json), premiere.js (timeline, previews, swaps).

const { storage, shell } = require("uxp");
const PLUGIN_VERSION = (() => { try { return require("uxp").versions.plugin; } catch (e) { return ""; } })();
const L = window.TOLib, P = window.TOPremiere;
const $ = (id) => document.getElementById(id);
const lib = L.lib;

let busy = false;
let selected = "";
let clientFilter = "all";        // "all" | "fav" | "none" | client id
let typeFilter = "";
const picked = new Set();        // several templates chosen with cmd-click / shift-click
let dialogs = 0;                 // open pop-ups: the folder check waits while there is one
let ready = false;               // the saved library has been read
const thumbCache = new Map();   // preview file -> data url

// ---------- dialogs ----------
// Roomy fixed sizes with the content scrolling inside, so nothing is ever clipped. The window's
// own close button closes it (no Done buttons); the title bar just says the panel's name.
async function showDlg(id, w, h) {
  // Seen in Premiere 27: the window keeps the size it first opened at (asking 230 still gave 250),
  // the <dialog> element only paints as tall as its content or CSS height (grey showed under it),
  // and it adds ~36px padding all round. Never shrink a dialog's size once shipped. So the
  // element is sized to the whole window, and .dlg fills what's left with the buttons pinned to
  // the bottom, so a short dialog reads as a normal dialog instead of a gap.
  const d = $(id), inner = d.querySelector(".dlg");
  d.style.width = w + "px"; d.style.height = h + "px"; d.style.overflow = "hidden";
  if (inner) { inner.style.height = (h - 72) + "px"; inner.style.maxHeight = ""; inner.style.overflowY = "auto"; }
  dialogs++;
  try { return await d.uxpShowModal({ title: "TO Graphics", resize: "none", size: { width: w, height: h } }); }
  finally { dialogs--; }
}

// ---------- status ----------
let statusTimer = null;
function setStatus(msg, cls) {
  const el = $("status");
  el.textContent = msg || "";
  el.className = cls || "muted";
  clearTimeout(statusTimer);
  if (msg && cls === "ok") statusTimer = setTimeout(() => setStatus(""), 7000);
}

// ---------- helpers ----------
const prefs = () => lib.prefs;
function isCaption(it) { return !!it.captioneer; }
function visible(it) {
  if (it.hidden && !prefs().showHidden) return false;
  if (isCaption(it) && !prefs().showCaptions && !it.unhidden) return false;
  return true;
}
function clientName(id) { const c = L.clientById(id); return c ? c.name : ""; }
function fmtDur(s) { if (!s) return ""; return s < 10 ? (Math.round(s * 10) / 10) + "s" : Math.round(s) + "s"; }
function keys() { return Object.keys(lib.items); }
const query = () => String($("search").value || "").trim().toLowerCase();
// Adding or swapping while previews render would land in the preview sequence.
function blocked() {
  if (previewing) { setStatus("Previews are being made. Wait for them to finish, or press Stop.", "err"); return true; }
  return busy;
}

// Base64 for preview images (UXP has no FileReader for this).
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64(buf) {
  const a = new Uint8Array(buf);
  let out = "", i = 0;
  for (; i + 2 < a.length; i += 3) {
    const n = (a[i] << 16) | (a[i + 1] << 8) | a[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < a.length) {
    const n = (a[i] << 16) | ((i + 1 < a.length ? a[i + 1] : 0) << 8);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < a.length ? B64[(n >> 6) & 63] : "=") + "=";
  }
  return out;
}
const thumbLoads = new Map();   // file -> promise, so a preview is never read twice at once
function thumbUrl(key) {
  const it = lib.items[key];
  return it && it.thumb ? frameUrl(it.thumb) : Promise.resolve("");
}
function frameUrl(file) {
  if (thumbCache.has(file)) return Promise.resolve(thumbCache.get(file));
  if (!thumbLoads.has(file)) thumbLoads.set(file, (async () => {
    try {
      const f = await (await L.thumbsFolder()).getEntry(file);
      const data = await f.read({ format: storage.formats.binary });
      const url = (/\.png$/i.test(file) ? "data:image/png;base64," : "data:image/jpeg;base64,") + b64(data);
      thumbCache.set(file, url);
      // Previews made before 1.1.7 don't say where the graphic sits in the frame: work it out once.
      for (const it of Object.values(lib.items)) if (it.thumb === file && it.crop === undefined) { const look = window.TOPixels.analyse(data); it.crop = look ? look.crop : null; L.save(); }
      return url;
    } catch (e) { return ""; }
    finally { thumbLoads.delete(file); }
  })());
  return thumbLoads.get(file);
}

// ---------- client chips (wrap, never scroll) ----------
function renderClients() {
  const box = $("clients");
  box.innerHTML = "";
  const all = keys().filter((k) => visible(lib.items[k]));
  const chip = (id, label, n, title) => {
    const d = document.createElement("div");
    d.className = "chip" + (clientFilter === id ? " on" : "");
    d.textContent = label;
    if (n !== undefined) { const s = document.createElement("span"); s.className = "n"; s.textContent = n; d.appendChild(s); }
    if (title) d.title = title;
    d.addEventListener("click", () => { clientFilter = id; prefs().lastClient = id; L.save(); picked.clear(); render(); });
    box.appendChild(d);
  };
  chip("all", "All", all.length);
  const favs = all.filter((k) => lib.items[k].fav).length;
  if (favs) chip("fav", "★ Favourites", favs);
  for (const c of [...lib.clients].sort((a, b) => a.name.localeCompare(b.name))) {
    const n = all.filter((k) => lib.items[k].client === c.id).length;
    if (n || clientFilter === c.id) chip(c.id, c.name, n, "Rename clients in Settings");
  }
  const none = all.filter((k) => !lib.items[k].client || !L.clientById(lib.items[k].client)).length;
  if (none) chip("none", "Unsorted", none);
}

function inClient(it) {
  if (clientFilter === "all") return true;
  if (clientFilter === "fav") return !!it.fav;
  if (clientFilter === "none") return !it.client || !L.clientById(it.client);
  return it.client === clientFilter;
}

// Type + shape filter: one dropdown instead of a second row of chips.
function renderTypes(list) {
  const sel = $("typeSel");
  const counts = new Map(), shapes = new Map();
  for (const k of list) {
    for (const t of lib.items[k].types || []) counts.set(t, (counts.get(t) || 0) + 1);
    const s = L.shapeOf(lib.items[k]); if (s.tag) shapes.set(s.tag, (shapes.get(s.tag) || 0) + 1);
  }
  if (typeFilter && !(typeFilter.startsWith("shape:") ? shapes.has(typeFilter.slice(6)) : counts.has(typeFilter))) typeFilter = "";
  sel.innerHTML = "";
  const opt = (v, label) => { const o = document.createElement("option"); o.value = v; o.textContent = label; if (v === typeFilter) o.selected = true; sel.appendChild(o); };
  opt("", "All types");
  for (const t of L.TYPE_NAMES) if (counts.has(t)) opt(t, `${t} (${counts.get(t)})`);
  if (shapes.size > 1) for (const s of [...shapes.keys()].sort()) opt("shape:" + s, `${s} only`);
}
$("typeSel").addEventListener("change", () => { typeFilter = $("typeSel").value; render(); });
function inType(it) {
  if (!typeFilter) return true;
  if (typeFilter.startsWith("shape:")) return L.shapeOf(it).tag === typeFilter.slice(6);
  return (it.types || []).includes(typeFilter);
}

// ---------- grid ----------
// Tiles are kept between renders and only rebuilt when something on them changed, so searching,
// starring and filtering don't blank the previews.
const tileCache = new Map();    // "" or "recent:" + key -> { sig, el, frame, w, h }
let order = [];                 // keys as shown, for the arrow keys and shift-click
const GAP = 6;
const SIZES = { s: { col: 74, h: 92 }, m: { col: 100, h: 140 }, l: { col: 156, h: 230 } };

function colsNow() {
  const grid = $("grid"), size = SIZES[prefs().size] || SIZES.m;
  let w = grid.clientWidth || grid.offsetWidth || 332;
  if (grid.offsetWidth && grid.offsetWidth - w < 4) w -= 14;   // keep room for the scrollbar
  const n = Math.max(1, Math.floor(w / (size.col + GAP)));
  return { n, w: Math.floor(w / n) - GAP, h: size.h };
}
// What's shown of a template: the graphic itself when zoomed in, else the whole frame.
function viewOf(it) {
  const ratio = L.shapeOf(it).ratio, c = prefs().zoom !== false && it.crop;
  return c ? { ratio: ratio * c.w / c.h, crop: c } : { ratio, crop: null };
}
// Puts the preview in a box w × h, zoomed in on `crop` if there is one.
function placeImg(img, w, h, crop) {
  const c = crop || { x: 0, y: 0, w: 1, h: 1 }, iw = w / c.w, ih = h / c.h;
  img.width = Math.round(iw); img.height = Math.round(ih);
  Object.assign(img.style, { position: "absolute", width: Math.round(iw) + "px", height: Math.round(ih) + "px", left: Math.round(-c.x * iw) + "px", top: Math.round(-c.y * ih) + "px" });
}

function render() {
  if (!ready) return;
  renderClients();
  const q = query();
  const inClientList = keys().filter((k) => visible(lib.items[k]) && inClient(lib.items[k]));
  renderTypes(inClientList);
  const list = inClientList.filter((k) => {
    const it = lib.items[k];
    if (!inType(it)) return false;
    if (q && !(`${it.name} ${clientName(it.client)} ${(it.types || []).join(" ")}`.toLowerCase().includes(q))) return false;
    return true;
  });
  list.sort((a, b) => (lib.items[a].name || a).localeCompare(lib.items[b].name || b, undefined, { numeric: true }));
  for (const k of [...picked]) if (!list.includes(k)) picked.delete(k);
  $("count").textContent = list.length ? `${list.length} template${list.length === 1 ? "" : "s"}` : "";
  const cols = colsNow();
  const nodes = [];
  order = [];
  const heading = (text, n) => {
    const h = document.createElement("div");
    h.className = "group disp";
    h.textContent = text;   // as typed (Tyler names some clients in lowercase)
    if (n) { const s = document.createElement("span"); s.className = "n"; s.textContent = n; h.appendChild(s); }
    nodes.push(h);
  };
  if (!list.length) {
    const e = document.createElement("div");
    e.className = "empty";
    e.textContent = keys().length ? "Nothing here. Try another client or type." : "No templates yet. Export a Motion Graphics Template from After Effects to Local Templates, or press Import.";
    nodes.push(e);
  }
  const plain = !q && !typeFilter;
  // One row of the last few added, when there's enough below to make it worth having.
  const recent = plain && list.length > 12 ? list.filter((k) => lib.items[k].used).sort((a, b) => lib.items[b].used - lib.items[a].used) : [];
  if (recent.length) {
    heading("Recently used");
    nodes.push(...rows(recent, cols, "recent:", 1));
  }
  // In "All", group by client.
  const groups = new Map();
  if (clientFilter === "all" && plain) {
    for (const k of list) {
      const g = clientName(lib.items[k].client) || "Unsorted";
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(k);
    }
  } else groups.set("", list);
  for (const g of [...groups.keys()].sort((a, b) => (a === "Unsorted") - (b === "Unsorted") || a.localeCompare(b))) {
    if (g && groups.size > 1) heading(g, groups.get(g).length);
    else if (recent.length) heading(g || "Everything", list.length);
    nodes.push(...rows(groups.get(g), cols, ""));
    order.push(...groups.get(g));
  }
  // Only touch what moved.
  const grid = $("grid");
  let at = grid.firstChild;
  for (const n of nodes) { if (n === at) at = at.nextSibling; else grid.insertBefore(n, at); }
  while (at) { const next = at.nextSibling; grid.removeChild(at); at = next; }
  markChosen();
  renderDetail();
  loadPreviews();
}

// Lays templates out in rows of equal columns (wide templates take two, zoomed-in ones only when very wide), each row only as tall as
// its tallest preview.
function rows(list, cols, where, maxRows) {
  const out = [];
  let row = [], used = 0, count = 0;
  const flush = () => {
    if (!row.length) return;
    const h = Math.max(...row.map((t) => t.h));
    for (const t of row) t.slot.style.height = h + 2 + "px";
    out.push(...row.map((t) => t.el));
    row = []; used = 0; count++;
  };
  for (const k of list) {
    const v = viewOf(lib.items[k]), span = v.ratio >= (v.crop ? 2.6 : 1.4) && cols.n > 1 ? 2 : 1;
    if (used + span > cols.n) flush();
    if (maxRows && count >= maxRows) break;
    row.push(tile(k, where, cols.w * span + GAP * (span - 1), cols.h, v));
    used += span;
  }
  if (!maxRows || count < maxRows) flush();
  return out;
}

function tile(key, where, tw, maxH, view) {
  const it = lib.items[key];
  const fw = tw - 14;
  let h = maxH, w = Math.round(maxH * view.ratio);
  if (w > fw) { w = fw; h = Math.max(8, Math.round(fw / view.ratio)); }
  const fresh = it.updated && Date.now() - it.updated < 3 * 864e5 ? "upd" : it.added && Date.now() - it.added < 3 * 864e5 && it.seen !== true ? "new" : "";
  // Client only when results aren't grouped by client already.
  const grouped = clientFilter === "all" && !query() && !typeFilter && !where;
  const meta = [grouped || L.clientById(clientFilter) ? "" : clientName(it.client), (it.types || [])[0], fmtDur(it.dur)].filter(Boolean).join(" · ");
  const sig = JSON.stringify([it.name, it.file, tw, w, h, view.crop, it.thumb, it.fav, it.hidden, it.unhidden, fresh, meta]);
  const hit = tileCache.get(where + key);
  if (hit && hit.sig === sig) return hit;

  const t = document.createElement("div");
  t.className = "tile" + (it.hidden || (isCaption(it) && !it.unhidden) ? " hid" : "");
  t.style.width = tw + "px";
  const slot = document.createElement("div");
  slot.className = "slot";
  const frame = document.createElement("div");
  frame.className = "frame";
  frame.style.width = w + "px"; frame.style.height = h + "px";
  slot.appendChild(frame);
  const made = { sig, el: t, slot, frame, key, w, h, crop: view.crop, img: null };
  if (it.thumb && thumbCache.has(it.thumb)) showImg(made, thumbCache.get(it.thumb));
  else {
    const ph = document.createElement("div");
    ph.className = "ph";
    ph.style.width = w + "px"; ph.style.height = h + "px";
    ph.textContent = it.thumb ? "" : "No preview yet";
    frame.appendChild(ph);
  }
  if (fresh) { const b = document.createElement("div"); b.className = "badge " + fresh; b.textContent = fresh === "upd" ? "Updated" : "New"; frame.appendChild(b); }
  const star = document.createElement("img");
  star.className = "star" + (it.fav ? " on" : ""); star.width = 12; star.height = 12;
  star.src = it.fav ? "icons/star_on.png" : "icons/star_off_d.png";
  star.title = it.fav ? "Remove from favourites" : "Add to favourites";
  star.addEventListener("click", (ev) => { ev.stopPropagation(); it.fav = !it.fav; L.save(); render(); });
  frame.appendChild(star);
  t.appendChild(slot);
  const n = document.createElement("div"); n.className = "tname"; n.textContent = it.name || key; t.appendChild(n);
  const m = document.createElement("div"); m.className = "tmeta"; m.textContent = meta; t.appendChild(m);
  t.addEventListener("click", (ev) => choose(key, ev));
  t.addEventListener("dblclick", (ev) => { if (!ev.metaKey && !ev.ctrlKey && !ev.shiftKey) addToTimeline(key); });
  t.addEventListener("mouseenter", () => flick(made, true));
  t.addEventListener("mouseleave", () => flick(made, false));
  t.title = it.name + (it.file && it.file.replace(/\.mogrt$/i, "") !== it.name ? `\n${it.file}` : "") + "\nDouble-click to add at the playhead. Cmd-click or Shift-click to choose several.";
  tileCache.set(where + key, made);
  return made;
}
function showImg(t, url) {
  if (!url) return;
  if (!t.img) {
    t.img = document.createElement("img");
    const ph = t.frame.querySelector(".ph");
    if (ph) t.frame.replaceChild(t.img, ph); else t.frame.insertBefore(t.img, t.frame.firstChild);
    placeImg(t.img, t.w, t.h, t.crop);
  }
  t.img.src = url;
}
// Reads previews that aren't loaded yet, a few at a time, top of the grid first.
let loading = false;
async function loadPreviews() {
  if (loading) return;
  loading = true;
  try {
    const failed = new Set();
    for (;;) {
      const want = order.filter((k) => lib.items[k] && lib.items[k].thumb && !thumbCache.has(lib.items[k].thumb) && !failed.has(lib.items[k].thumb)).slice(0, 6);
      if (!want.length) break;
      let zoomed = false;
      await Promise.all(want.map(async (k) => {
        const it = lib.items[k], before = it.crop, file = it.thumb;
        const url = await thumbUrl(k);
        if (!url) { failed.add(file); return; }
        if (it.crop && before === undefined) zoomed = true;   // its shape on screen changes
        else for (const w of ["", "recent:"]) { const t = tileCache.get(w + k); if (t && !t.img) showImg(t, url); }
      }));
      if (zoomed) render();
    }
  } finally { loading = false; }
}
// Hover: flick through the frames kept when the preview was made.
let flicking = null;
function flick(t, on) {
  if (flicking) { clearInterval(flicking.timer); if (flicking.t.img) flicking.t.img.src = flicking.back; flicking = null; }
  const it = lib.items[t.key];
  if (!on || !it || !t.img || previewing || (it.frames || []).length < 2) return;
  const me = flicking = { t, back: thumbCache.get(it.thumb), timer: null };
  Promise.all(it.frames.map(frameUrl)).then((urls) => {
    urls = urls.filter(Boolean);
    if (flicking !== me || urls.length < 2) return;
    let i = 0;
    me.timer = setInterval(() => { i = (i + 1) % urls.length; t.img.src = urls[i]; }, 450);
  });
}

// ---------- choosing ----------
function markChosen() {
  for (const t of tileCache.values()) t.el.classList.toggle("sel", picked.size ? picked.has(t.key) : t.key === selected);
}
function choose(key, ev) {
  if (ev && (ev.metaKey || ev.ctrlKey || ev.shiftKey)) {
    if (!picked.size && selected && order.includes(selected)) picked.add(selected);
    if (ev.shiftKey && order.includes(selected)) {
      const a = order.indexOf(selected), b = order.indexOf(key);
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) picked.add(order[i]);
    } else if (picked.has(key)) picked.delete(key); else picked.add(key);
    if (picked.size === 1) { selected = [...picked][0]; picked.clear(); } else selected = key;
  } else { picked.clear(); selected = key; }
  if (lib.items[selected]) lib.items[selected].seen = true;
  markChosen();
  renderDetail();
}
function reveal(key) {
  const t = tileCache.get(key), g = $("grid");
  if (!t) return;
  const top = t.el.offsetTop - g.offsetTop, h = t.el.offsetHeight;
  if (top < g.scrollTop) g.scrollTop = Math.max(0, top - 8);
  else if (top + h > g.scrollTop + g.clientHeight) g.scrollTop = top + h - g.clientHeight + 8;
}
// Search box: up/down move through the results, Enter adds, Esc clears.
$("search").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    if (!order.length) return;
    e.preventDefault();
    const i = order.indexOf(selected);
    choose(order[i < 0 ? 0 : Math.max(0, Math.min(order.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]);
    reveal(selected);
  } else if (e.key === "Enter") {
    const k = order.includes(selected) ? selected : query() ? order[0] : "";
    if (!k) return;
    e.preventDefault();
    choose(k);
    addToTimeline(k);
  } else if (e.key === "Escape" && query()) { $("search").value = ""; render(); }
});

// ---------- detail ----------
function fillClients(sel, first, cur) {
  sel.innerHTML = "";
  const opt = (v, label) => { const o = document.createElement("option"); o.value = v; o.textContent = label; if (v === cur) o.selected = true; sel.appendChild(o); };
  if (first) opt("__keep", first);
  opt("", "Unsorted");
  for (const c of [...lib.clients].sort((a, b) => a.name.localeCompare(b.name))) opt(c.id, c.name);
  opt("__new", "New client…");
}
function fillTypes(sel, first, cur) {
  sel.innerHTML = "";
  const opt = (v, label) => { const o = document.createElement("option"); o.value = v; o.textContent = label; if (v === cur) o.selected = true; sel.appendChild(o); };
  if (first) opt("__keep", first);
  opt("", "No type");
  for (const t of L.TYPE_NAMES) opt(t, t);
}
function renderDetail() {
  const it = lib.items[selected], many = picked.size > 1;
  $("detail").classList.toggle("on", !!it || many);
  $("detail").classList.toggle("many", many);
  document.body.classList.toggle("choosing", !!it || many);
  if (many) {
    $("dName").textContent = `${picked.size} chosen`;
    $("dMeta").textContent = "Move them all to a client, or give them a type.";
    fillClients($("dClient"), "Move to client…", "__keep");
    fillTypes($("dType"), "Set type…", "__keep");
    $("dHide").textContent = [...picked].every((k) => lib.items[k].hidden) ? "Show" : "Hide";
    $("dPic").style.display = "none";
    return;
  }
  if (!it) return;
  $("dName").textContent = it.name;
  const sh = L.shapeOf(it);
  $("dMeta").textContent = [sh.tag && it.w ? `${sh.tag} (${it.w}×${it.h})` : "", fmtDur(it.dur), it.app === "aefx" ? "After Effects" : it.app === "pr" ? "Premiere" : "", it.hidden ? "hidden" : ""].filter(Boolean).join(" · ");
  fillClients($("dClient"), "", it.client || "");
  fillTypes($("dType"), "", (it.types || [])[0] || "");
  // The whole frame, at the template's real shape: the grid may be zoomed in.
  const pic = $("dPic"), url = it.thumb && thumbCache.get(it.thumb);
  pic.style.display = url ? "" : "none";
  if (url) {
    let h = 72, w = Math.round(72 * sh.ratio);
    if (w > 104) { w = 104; h = Math.round(104 / sh.ratio); }
    pic.width = w; pic.height = h; pic.style.width = w + "px"; pic.style.height = h + "px";
    if (pic.src !== url) pic.src = url;
  } else if (it.thumb) { const k = selected; thumbUrl(k).then((u) => { if (u && selected === k && !picked.size) renderDetail(); }); }
}
const chosen = () => (picked.size > 1 ? [...picked] : selected ? [selected] : []).filter((k) => lib.items[k]);
$("dType").addEventListener("change", () => {
  const v = $("dType").value, list = chosen();
  if (v === "__keep" || !list.length) return;
  for (const k of list) lib.items[k].types = v ? [v] : [];
  L.save();
  render();
  if (list.length > 1) setStatus(`✓ ${list.length} templates set to ${v || "no type"}`, "ok");
});

$("dClient").addEventListener("change", async () => {
  const list = chosen();
  let v = $("dClient").value;
  if (v === "__keep" || !list.length) return;
  const starts = [...new Set(list.map((k) => L.prefixOf(lib.items[k].name)))];
  const prefix = starts.length === 1 ? starts[0] : "";
  if (v === "__new") {
    const c = await editClient(null, prefix);
    if (!c) { renderDetail(); return; }
    v = c.id;
  }
  for (const k of list) if (lib.items[k]) lib.items[k].client = v;
  // Learn the name start: if this client has none yet, templates starting the same way follow.
  const c = L.clientById(v);
  if (c && prefix && !(c.prefixes || []).length) c.prefixes = [prefix];
  picked.clear();
  L.save();
  render();
  if (list.length > 1) setStatus(`✓ ${list.length} templates moved to ${c ? c.name : "Unsorted"}`, "ok");
});
$("dHide").addEventListener("click", () => {
  const list = chosen(), hide = !list.every((k) => lib.items[k].hidden);
  for (const k of list) { const it = lib.items[k]; it.hidden = hide; if (isCaption(it)) it.unhidden = !hide; }
  picked.clear(); selected = "";
  L.save();
  render();
  setStatus(`✓ ${list.length} templates ${hide ? "hidden" : "shown"}`, "ok");
});
$("dAll").addEventListener("click", () => { for (const k of order) picked.add(k); markChosen(); renderDetail(); });
$("dClose").addEventListener("click", () => { selected = ""; picked.clear(); render(); });
$("dAdd").addEventListener("click", () => selected && addToTimeline(selected));
$("dUses").addEventListener("click", () => selected && offerSwap([selected], true));
$("dMore").addEventListener("click", () => selected && openMore(selected));

// ---------- actions ----------
async function addToTimeline(key) {
  if (blocked()) return;
  busy = true;
  try {
    const r = await P.addToTimeline(key);
    lib.items[key].used = Date.now();
    L.save();
    setStatus(`✓ Added ${lib.items[key].name} on V${r.track}`, "ok");
  } catch (e) { setStatus(e.message || String(e), "err"); }
  finally { busy = false; }
}

// Client dialog. id null = new client. Returns the client (or null).
async function editClient(id, prefixHint) {
  const c = id ? L.clientById(id) : null;
  $("cliName").value = c ? c.name : "";
  $("cliPrefixes").value = c ? (c.prefixes || []).join(", ") : (prefixHint || "");
  $("cliDel").style.display = c ? "" : "none";
  $("cliTitle").textContent = c ? "Rename client" : "New client";
  // The auto-sort bit stays as one plain line; "Change" opens the box only if wanted.
  const pre = String($("cliPrefixes").value || "").trim();
  $("cliAutoEdit").style.display = "none";
  $("cliAuto").innerHTML = "";
  const line = document.createElement("span");
  line.textContent = pre ? `New templates starting "${pre}" go here automatically. ` : "";
  const ch = document.createElement("span");
  ch.className = "linkbtn"; ch.style.padding = "0";
  ch.textContent = pre ? "Change" : "Auto-sort new templates into this client…";
  ch.addEventListener("click", () => { $("cliAuto").style.display = "none"; $("cliAutoEdit").style.display = ""; });
  $("cliAuto").style.display = "";
  $("cliAuto").appendChild(line); $("cliAuto").appendChild(ch);
  let r = null;
  try { r = await showDlg("cliDlg", 380, 270); } catch (e) {}
  const name = String($("cliName").value || "").trim();
  const prefixes = String($("cliPrefixes").value || "").split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  if (r === "del" && c) { L.removeClient(c.id); if (clientFilter === c.id) clientFilter = "all"; render(); return null; }
  if (r !== "ok" || !name) return null;
  let out = c;
  if (c) { L.renameClient(c.id, name); c.prefixes = prefixes; L.save(); }
  else out = L.addClient(name, prefixes);
  // Unsorted templates with a matching prefix join this client.
  if (prefixes.length) {
    for (const it of Object.values(lib.items)) {
      if ((!it.client || !L.clientById(it.client)) && prefixes.some((p) => p.toUpperCase() === L.prefixOf(it.name).toUpperCase())) it.client = out.id;
    }
    L.save();
  }
  render();
  return out;
}
$("cliYes").addEventListener("click", () => $("cliDlg").close("ok"));
$("cliNo").addEventListener("click", () => $("cliDlg").close(null));
$("cliDel").addEventListener("click", () => $("cliDlg").close("del"));

// More… for one template
const sw = (el, on) => el.classList.toggle("on", !!on);
async function openMore(key) {
  if (blocked()) return;
  const it = lib.items[key];
  $("moreTitle").textContent = it.name;
  $("mName").value = it.name;
  $("mNameErr").textContent = "";
  sw($("mFav"), it.fav);
  sw($("mHide"), it.hidden || (isCaption(it) && !it.unhidden));
  $("mAt").value = String(it.thumbAt || 0);
  let r = null;
  try { r = await showDlg("moreDlg", 400, 640); } catch (e) {}
  if (r === "redo") previews([selected], true);
  // The name may have been changed in the pop-up, which changes the key.
  if (r === "remove") removeTemplate(selected);
  if (r === "replace") replaceVersion(selected);
}
$("mFav").addEventListener("click", () => { const it = lib.items[selected]; if (!it) return; it.fav = !it.fav; sw($("mFav"), it.fav); L.save(); render(); });
$("mHide").addEventListener("click", () => {
  const it = lib.items[selected]; if (!it) return;
  const nowHidden = !$("mHide").classList.contains("on");
  it.hidden = nowHidden;
  if (isCaption(it)) it.unhidden = !nowHidden;
  sw($("mHide"), nowHidden);
  L.save(); render();
});
$("mAt").addEventListener("change", () => { const it = lib.items[selected]; if (!it) return; it.thumbAt = parseFloat($("mAt").value) || 0; L.save(); });
$("mRedo").addEventListener("click", () => $("moreDlg").close("redo"));
$("mReplace").addEventListener("click", () => $("moreDlg").close("replace"));
async function doRename() {
  const key = selected, it = lib.items[key];
  if (!it) return;
  const name = String($("mName").value || "").trim();
  if (!name || name === it.name) return;
  try {
    const newKey = await L.renameTemplate(key, name);
    selected = newKey;
    $("moreTitle").textContent = name;
    $("mNameErr").textContent = "Renamed. Copies already in projects keep their old name, and Update still finds them.";
    setStatus(`✓ Renamed to ${name}`, "ok");
    render();
  } catch (e) { $("mNameErr").textContent = e.message || String(e); }
}
$("mRename").addEventListener("click", doRename);
$("mName").addEventListener("keydown", (e) => { if (e.key === "Enter") doRename(); });
$("dName").addEventListener("dblclick", () => selected && openMore(selected));
$("mRemove").addEventListener("click", () => $("moreDlg").close("remove"));
$("mFinder").addEventListener("click", () => showInFinder(L.pathOf(selected).replace(/[\/\\][^\/\\]*$/, "")));
async function showInFinder(dir) {
  try { const err = await shell.openPath(dir); if (err) throw new Error(err); }
  catch (e) { setStatus("Couldn't open the folder: " + dir, "err"); }
}
async function removeTemplate(key) {
  const it = lib.items[key];
  if (!it) return;
  $("rmText").textContent = `"${it.name}" is taken out of your templates (and Premiere's Local Templates). Projects already using it aren't affected. A copy is kept in the hidden ".to-graphics/removed" folder.`;
  let r = null;
  try { r = await showDlg("rmDlg", 400, 250); } catch (e) {}
  if (r !== "go") return;
  try { await L.removeFile(key); if (selected === key) selected = ""; setStatus(`✓ Removed ${it.name}`, "ok"); }
  catch (e) { setStatus(e.message || String(e), "err"); }
  render();
}
$("rmYes").addEventListener("click", () => $("rmDlg").close("go"));
$("rmNo").addEventListener("click", () => $("rmDlg").close(null));

// ---------- adding templates ----------
async function askClash(existingKey, name) {
  const it = lib.items[existingKey] || {};
  $("clashText").textContent = `"${it.name || name}" is already in your templates. Replace it with this new version (it keeps its client and type), or keep both?`;
  let r = null;
  try { r = await showDlg("clashDlg", 440, 250); } catch (e) {}
  // Closing the window (it answers "reasonCanceled") counts as Skip.
  return r === "replace" || r === "keep" ? r : null;
}
$("clashReplace").addEventListener("click", () => $("clashDlg").close("replace"));
$("clashKeep").addEventListener("click", () => $("clashDlg").close("keep"));
$("clashSkip").addEventListener("click", () => $("clashDlg").close(null));

async function addFiles() {
  if (blocked()) return;
  let files = [];
  try { files = await storage.localFileSystem.getFileForOpening({ allowMultiple: true, types: ["mogrt"] }); } catch (e) { return; }
  if (!files) return;
  if (!Array.isArray(files)) files = [files];
  if (!files.length) return;
  busy = true;
  const replaced = [], added = [];
  try {
    for (const f of files) {
      const r = await L.addFile(f, askClash);
      if (!r) continue;
      (r.replaced ? replaced : added).push(r.key);
    }
  } catch (e) { setStatus(e.message || String(e), "err"); }
  finally { busy = false; }
  await refresh(true);
  if (added.length || replaced.length) setStatus(`✓ ${added.length ? added.length + " added" : ""}${added.length && replaced.length ? ", " : ""}${replaced.length ? replaced.length + " updated" : ""}`, "ok");
  if (added.length === 1 && !replaced.length) { selected = added[0]; render(); }
}
$("addBtn").addEventListener("click", addFiles);

async function replaceVersion(key) {
  if (blocked()) return;
  let f = null;
  try { f = await storage.localFileSystem.getFileForOpening({ types: ["mogrt"] }); } catch (e) { return; }
  if (!f) return;
  try { await L.replaceFile(key, f); } catch (e) { setStatus(e.message || String(e), "err"); return; }
  await refresh(true);
}

// ---------- previews ----------
let previewing = false;
let stopPreviews = false;
const mins = (s) => (s < 50 ? `${Math.max(5, Math.ceil(s / 5) * 5)} seconds` : `${Math.max(1, Math.round(s / 60))} min`);
async function previews(list, force) {
  if (previewing || busy || !list.length) return;
  previewing = true; stopPreviews = false;
  flick({}, false);
  const total = list.length, began = Date.now();
  let n = 0;
  const tell = () => {
    const each = n ? (Date.now() - began) / n / 1000 : 0;
    showNotice(`Making previews… ${n} of ${total}${n && n < total ? `, about ${mins(each * (total - n))} left` : ""}`, "", true, null, () => { stopPreviews = true; setStatus("Stopping after this one…"); });
  };
  tell();
  try {
    if (force) for (const k of list) { const it = lib.items[k]; if (it) it.thumbFor = 0; }
    const made = await P.makePreviews(list, () => { n++; if (!stopPreviews) tell(); }, () => stopPreviews);
    if (n) { prefs().previewSecs = Math.round((Date.now() - began) / n / 100) / 10; L.save(); }
    if (stopPreviews) { for (const k of list) snoozed.add(k); setStatus(`Stopped. ${made} preview${made === 1 ? "" : "s"} made.`, "ok"); }
    else setStatus(made === total ? `✓ ${made} preview${made === 1 ? "" : "s"} made` : `Made ${made} of ${total} previews. The rest didn't render.`, made === total ? "ok" : "err");
  } catch (e) {
    setStatus(e.message || String(e), "err");
  } finally {
    previewing = false;
    hideNotice();
    render();
    checkPending();
  }
}
function needPreview() {
  return keys().filter((k) => { const it = lib.items[k]; return visible(it) && (!it.thumb || it.thumbFor !== it.mtime) && it.previewTried !== it.mtime; });
}

// ---------- notice bar (one at a time) ----------
let noticeYes = null, noticeNo = null;
function showNotice(text, yesLabel, working, onYes, onNo) {
  $("noticeText").textContent = text;
  $("notice").classList.add("on");
  $("notice").classList.toggle("work", !!working);
  $("noticeYes").style.display = yesLabel ? "" : "none";
  $("noticeNo").style.display = yesLabel || onNo ? "" : "none";
  $("noticeNo").textContent = working ? "Stop" : "Later";
  $("noticeYes").textContent = yesLabel || "";
  noticeYes = onYes || null; noticeNo = onNo || null;
}
function hideNotice() { $("notice").classList.remove("on"); noticeYes = noticeNo = null; }
$("noticeYes").addEventListener("click", () => { const f = noticeYes; hideNotice(); if (f) f(); });
$("noticeNo").addEventListener("click", () => { const f = noticeNo; if (!previewing) hideNotice(); if (f) f(); });

let snoozed = new Set();
async function hasProject() { try { return !!(await require("premierepro").Project.getActiveProject()); } catch (e) { return false; } }
// Nothing starts on its own: new versions and missing previews wait in the notice bar.
const newVersions = new Set();
async function checkPending() {
  if (previewing || busy || $("notice").classList.contains("on")) return;
  if (!(await hasProject())) return;
  if (newVersions.size) {
    const list = [...newVersions].filter((k) => lib.items[k]);
    newVersions.clear();
    let uses = [];
    try { uses = await P.findUses(list); } catch (e) {}
    if (uses.length && !previewing && !$("notice").classList.contains("on")) {
      const names = [...new Set(uses.map((u) => lib.items[u.key].name))];
      showNotice(`${names.length === 1 ? names[0] + " has" : names.length + " templates have"} a new version. This project uses ${uses.length} cop${uses.length === 1 ? "y" : "ies"} of the old one.`, "Review", false,
        async () => { await offerSwap(list, false); checkPending(); }, () => checkPending());
      return;
    }
  }
  const need = needPreview().filter((k) => !snoozed.has(k));
  if (!need.length || $("notice").classList.contains("on")) return;
  const secs = (prefs().previewSecs || 4) * need.length;
  showNotice(`${need.length} template${need.length === 1 ? " needs" : "s need"} a preview: about ${mins(secs)}. Premiere is busy while it renders them.`, "Make previews", false,
    () => previews(need), () => need.forEach((k) => snoozed.add(k)));
}

// ---------- new versions → timeline ----------
async function offerSwap(list, manual) {
  if (blocked()) return;
  let uses = [];
  if (manual) setStatus("Looking through this project…");
  try { uses = await P.findUses(list); } catch (e) { if (manual) setStatus(e.message || String(e), "err"); return; }
  if (manual) setStatus("");
  if (!uses.length) { if (manual) setStatus("Not used in this project.", "ok"); return; }
  const names = [...new Set(uses.map((u) => lib.items[u.key].name))];
  $("usesTitle").textContent = names.length === 1 ? `Update ${names[0]}?` : `Update ${names.length} templates?`;
  $("usesText").textContent = `${uses.length} cop${uses.length === 1 ? "y" : "ies"} in this project ${uses.length === 1 ? "uses" : "use"} the ${manual ? "template" : "old version"}:`;
  const box = $("usesList");
  box.innerHTML = "";
  const bySeq = new Map();
  for (const u of uses) bySeq.set(u.seq.name, (bySeq.get(u.seq.name) || 0) + 1);
  for (const [s, n] of bySeq) { const d = document.createElement("div"); d.textContent = `${s}${n > 1 ? ` (${n})` : ""}`; box.appendChild(d); }
  let r = null;
  try { r = await showDlg("usesDlg", 440, 460); } catch (e) {}
  if (r !== "go" || blocked()) return;
  busy = true;
  let n = 0;
  setStatus(`Updating 0 of ${uses.length}…`);
  try {
    const sum = await P.swapUses(uses, () => { n++; setStatus(`Updating ${n} of ${uses.length}…`); });
    const extra = [];
    if (sum.animated) extra.push(`${sum.animated} keyframed setting${sum.animated === 1 ? "" : "s"} left at the new defaults`);
    if (sum.skipped) extra.push(`${sum.skipped} setting${sum.skipped === 1 ? "" : "s"} couldn't be copied`);
    const fx = [...new Set(sum.effects)];
    if (fx.length) extra.push(`${fx.join(", ")} couldn't be copied`);
    if (sum.trimmed) extra.push(`${sum.trimmed} had a trimmed start and now play${sum.trimmed === 1 ? "s" : ""} from the beginning`);
    if (sum.moved) extra.push(`${sum.moved} left on a track above`);
    if (sum.failed) extra.push(`${sum.failed} couldn't be swapped, so the old version is still there`);
    // Anything worth reading stays up; a clean result clears itself.
    setStatus(`${sum.done ? `✓ Updated ${sum.done}` : "Nothing updated"}${extra.length ? ` (${extra.join("; ")})` : ""}`, sum.failed ? "err" : extra.length ? "note" : "ok");
  } catch (e) { setStatus(e.message || String(e), "err"); }
  finally { busy = false; }
}
$("usesYes").addEventListener("click", () => $("usesDlg").close("go"));
$("usesNo").addEventListener("click", () => $("usesDlg").close(null));

// ---------- watching the folder ----------
let lastChange = Date.now(), lastScan = 0;
async function refresh(fromAction) {
  let ch = { added: [], updated: [], removed: [] };
  try { ch = await L.scan(); } catch (e) { if (fromAction) setStatus(e.message || String(e), "err"); }
  lastScan = Date.now();
  if (ch.removed.includes(selected)) selected = "";
  const changed = ch.added.length || ch.updated.length || ch.removed.length;
  if (changed) {
    lastChange = Date.now();
    for (const [w, t] of [...tileCache]) if (!lib.items[t.key]) tileCache.delete(w);
  }
  if (fromAction) lastChange = Date.now();   // a file just added is picked up a few seconds later
  if (changed || fromAction) render();
  for (const k of ch.updated) if (visible(lib.items[k])) { newVersions.add(k); snoozed.delete(k); }
  await followProject();
  if (newVersions.size && !previewing && !busy && $("notice").classList.contains("on")) hideNotice();   // new versions come first
  checkPending();
}
// Often just after something changed, slowly when nothing is, and straight away when the mouse
// comes back to the panel (say, after exporting from After Effects).
function tick(force) {
  if (!ready || busy || previewing || dialogs) return;
  const every = Date.now() - lastChange < 60000 ? 4000 : 20000;
  if (Date.now() - lastScan >= (force ? 3000 : every)) refresh(false);
}

// Opens on the client whose name (or name start) is in the project's name, else the last one used.
let projectSeen = null;
async function followProject() {
  let name = "";
  try { const p = await require("premierepro").Project.getActiveProject(); name = p ? String(p.name || p.path || "") : ""; } catch (e) {}
  if (name === projectSeen) return;
  const first = projectSeen === null;
  projectSeen = name;
  const has = (id) => id === "all" || keys().some((k) => visible(lib.items[k]) && (id === "fav" ? lib.items[k].fav : id === "none" ? !L.clientById(lib.items[k].client) : lib.items[k].client === id));
  const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const words = ` ${flat(name.replace(/^.*[\/\\]/, "").replace(/\.prproj$/i, ""))} `;
  const match = name && lib.clients.filter((c) => has(c.id)).find((c) => [c.name, ...(c.prefixes || [])].some((s) => flat(s) && words.includes(` ${flat(s)} `)));
  const want = match ? match.id : first && has(prefs().lastClient) ? prefs().lastClient : "";
  if (want && want !== clientFilter && !query()) { clientFilter = want; picked.clear(); render(); }
}

// ---------- settings ----------
async function openSettings() {
  if (!ready) return;
  sw($("sCaps"), prefs().showCaptions);
  sw($("sHidden"), prefs().showHidden);
  sw($("sZoom"), prefs().zoom !== false);
  $("sPath").textContent = L.rootPath;
  const box = $("sClients");
  box.innerHTML = "";
  for (const c of [...lib.clients].sort((a, b) => a.name.localeCompare(b.name))) {
    const row = document.createElement("div");
    row.className = "secRow";
    const n = document.createElement("span");
    n.className = "grow";
    const count = Object.values(lib.items).filter((x) => x.client === c.id).length;
    n.textContent = `${c.name}  ·  ${count} template${count === 1 ? "" : "s"}`;
    const b = document.createElement("div");
    b.className = "btn ghost small";
    b.textContent = "Rename";
    b.addEventListener("click", () => $("setDlg").close("client:" + c.id));
    row.appendChild(n); row.appendChild(b); box.appendChild(row);
  }
  fillAbout();
  let r = null;
  try { r = await showDlg("setDlg", 420, 700); } catch (e) {}
  if (r && r.startsWith("client:")) { await editClient(r.slice(7)); return openSettings(); }
  if (r === "newClient") { await editClient(null); return openSettings(); }
  if (r === "redoAll") previews(keys().filter((k) => visible(lib.items[k])), true);
  if (r === "update") installUpdate();
}
$("logoBtn").addEventListener("click", openSettings);
$("sCaps").addEventListener("click", () => { prefs().showCaptions = !prefs().showCaptions; sw($("sCaps"), prefs().showCaptions); L.save(); render(); });
$("sHidden").addEventListener("click", () => { prefs().showHidden = !prefs().showHidden; sw($("sHidden"), prefs().showHidden); L.save(); render(); });
$("sZoom").addEventListener("click", () => { prefs().zoom = prefs().zoom === false; sw($("sZoom"), prefs().zoom); L.save(); render(); });
$("sNewClient").addEventListener("click", () => $("setDlg").close("newClient"));
$("sRedoAll").addEventListener("click", () => $("setDlg").close("redoAll"));
$("sInstall").addEventListener("click", () => $("setDlg").close("update"));
$("sOpen").addEventListener("click", () => showInFinder(L.rootPath));
$("sLog").addEventListener("click", async () => {
  const text = [`TO Graphics ${PLUGIN_VERSION}`, `Folder: ${L.rootPath}`, ...P.log].join("\n");
  try { await navigator.clipboard.setContent({ "text/plain": text }); $("sLog").textContent = "Copied"; } catch (e) { $("sLog").textContent = "Couldn't copy"; }
  setTimeout(() => { $("sLog").textContent = "Copy log"; }, 2000);
});

// ---------- update check (same as HQ) ----------
// latest.json on GitHub: { "version": "1.0.1", "url": "<.ccx address>", "notes": "…" }. If it's
// newer, a banner offers a one-click update: the .ccx is downloaded and handed to Creative Cloud.
const UPDATE_URL = document.body.getAttribute("data-update-url") || "";
let latestRelease = null, lastCheckResult = "Not checked yet", retryTimer = null;
function newerThan(a, b) {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0), pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
async function checkForUpdate(manual) {
  if (!UPDATE_URL || !PLUGIN_VERSION) return "";
  let ok = false;
  try {
    const res = await fetch(UPDATE_URL + "?t=" + Date.now());
    if (!res.ok) throw new Error(`GitHub replied ${res.status}`);
    const info = await res.json();
    ok = true;
    if (info && info.version && info.url && newerThan(info.version, PLUGIN_VERSION)) {
      latestRelease = info;
      $("updateText").textContent = `TO Graphics ${info.version} is available${info.notes ? `: ${info.notes}` : ""}`;
      $("updateBar").classList.add("on");
      lastCheckResult = `${info.version} available`;
    } else {
      latestRelease = null;
      $("updateBar").classList.remove("on");
      lastCheckResult = "Up to date";
    }
  } catch (e) {
    lastCheckResult = `Couldn't check: ${e && e.message ? e.message : e}`;
  } finally {
    if (!ok && !manual && !retryTimer) retryTimer = setTimeout(() => { retryTimer = null; checkForUpdate(); }, 5 * 60 * 1000);
  }
  return lastCheckResult;
}
async function installUpdate() {
  if (!latestRelease) return;
  const url = latestRelease.url;
  setStatus(`Downloading ${latestRelease.version}…`);
  try {
    const res = await fetch(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now());
    if (!res.ok) throw new Error("download failed");
    const data = await res.arrayBuffer();
    const folder = await storage.localFileSystem.getDataFolder();
    const file = await folder.createFile(`TOGraphics-update-${latestRelease.version}.ccx`, { overwrite: true });
    await file.write(data, { format: storage.formats.binary });
    const err = await shell.openPath(file.nativePath, "Install the latest TO Graphics with Creative Cloud");
    if (err) throw new Error(err);
    setStatus("Creative Cloud is installing the update. Click Install, then reopen this panel.", "ok");
  } catch (e) {
    try { await shell.openExternal(url, "Download the latest TO Graphics"); } catch (e2) {}
    setStatus("Couldn't install automatically. The update is downloading in your browser: double-click it to install.", "err");
  }
}
function fillAbout() {
  $("aboutVer").textContent = "TO Graphics" + (PLUGIN_VERSION ? " " + PLUGIN_VERSION : "");
  $("aboutUpd").textContent = latestRelease ? `Version ${latestRelease.version} is available` : lastCheckResult;
  $("sInstall").classList.toggle("hide", !latestRelease);
}
$("aboutCheck").addEventListener("click", async () => { $("aboutUpd").textContent = "Checking…"; await checkForUpdate(true); fillAbout(); });
$("updateBtn").addEventListener("click", installUpdate);

// ---------- preview size (S / M / L, remembered) ----------
function applySize() {
  const s = lib.prefs.size || "m";
  for (const d of document.querySelectorAll("#sizeSeg div")) d.classList.toggle("on", d.getAttribute("data-s") === s);
}
for (const d of document.querySelectorAll("#sizeSeg div")) {
  d.addEventListener("click", () => { lib.prefs.size = d.getAttribute("data-s"); L.save(); applySize(); render(); });
}

// ---------- panel size ----------
let shape = "";
function fit() {
  const h = window.innerHeight || document.body.clientHeight || 700, c = colsNow(), narrow = (window.innerWidth || document.body.clientWidth || 360) < 300;
  const now = `${h < 430}|${narrow}|${c.n}|${c.w}`;
  if (now === shape) return;
  shape = now;
  document.body.classList.toggle("short", h < 430);
  document.body.classList.toggle("narrow", narrow);
  render();
}
window.addEventListener("resize", fit);

// ---------- start ----------
$("search").addEventListener("input", () => { picked.clear(); render(); });
document.body.addEventListener("mouseenter", () => { fit(); tick(true); });
// If the saved clients and favourites can't be read, the panel waits and tries again rather than
// starting empty and saving over them.
async function start() {
  try {
    await L.templatesFolder();
    await L.load();
  } catch (e) {
    $("grid").innerHTML = "";
    const d = document.createElement("div");
    d.className = "empty";
    d.textContent = `${e.message || e} Trying again…`;
    $("grid").appendChild(d);
    setTimeout(start, 5000);
    return;
  }
  if (lib.prefs.showCaptions === undefined) lib.prefs.showCaptions = false;
  applySize();
  // 1.0.2: previews made before the Media Offline check (JPEGs) are remade once.
  for (const it of Object.values(lib.items)) if (it.thumb && /\.jpg$/i.test(it.thumb) && !it.pngRedo) { it.thumbFor = 0; it.previewTried = 0; it.pngRedo = true; }
  // First run: everything already in the folder is not "New".
  const firstRun = !keys().length;
  // What was here last time shows straight away; the folder is checked after.
  if (!firstRun) { ready = true; await followProject(); render(); }
  ready = true;
  fit();
  await refresh(true);
  if (firstRun && keys().length) { for (const k of keys()) lib.items[k].seen = true; L.save(); render(); }
  if (UPDATE_URL) { setTimeout(checkForUpdate, 1500); setInterval(checkForUpdate, 6 * 3600 * 1000); }
  setInterval(() => { fit(); tick(false); }, 2000);
}
start();
