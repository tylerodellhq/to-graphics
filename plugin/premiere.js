// TO Graphics: everything that touches the open Premiere project.
//  - add a template to the timeline at the playhead
//  - make preview thumbnails (Premiere renders a real frame of each template)
//  - find where a template is used in the project, and swap in its new version
//    (same place, same length, same track, with the text and settings copied across)

(function () {
  const ppro = require("premierepro");
  const { storage } = require("uxp");
  const L = window.TOLib;
  const log = [];
  const note = (s) => { log.push(new Date().toISOString().slice(11, 19) + " " + s); if (log.length > 400) log.shift(); };

  async function activeProject() {
    const p = await ppro.Project.getActiveProject();
    if (!p) throw new Error("Open a project first.");
    return p;
  }

  function runTransaction(project, undoName, build) {
    // Since Premiere 26.3 actions must be created inside lockedAccess, so build() runs in there.
    let ok = false, err = null;
    project.lockedAccess(() => {
      ok = project.executeTransaction((compound) => {
        try { for (const action of build()) if (action) compound.addAction(action); } catch (e) { err = e; }
      }, undoName);
    });
    if (err) throw err;
    if (!ok) throw new Error(`Premiere rejected: ${undoName}`);
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const T = (s) => ppro.TickTime.createWithSeconds(Math.max(0, s));

  // insertMogrtFromPath, inside lockedAccess as Adobe's sample does it.
  function insertMogrt(project, seq, path, atSeconds, vTrack) {
    let items = [];
    const editor = ppro.SequenceEditor.getEditor(seq);
    project.lockedAccess(() => {
      items = editor.insertMogrtFromPath(path, typeof atSeconds === "number" ? T(atSeconds) : atSeconds, vTrack, 0) || [];
    });
    return items;
  }

  async function videoClips(seq) {
    const out = [];
    const n = await seq.getVideoTrackCount();
    for (let i = 0; i < n; i++) {
      const track = await seq.getVideoTrack(i);
      if (!track) continue;
      const items = await track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
      for (const ti of items) out.push({ ti, track: i });
    }
    return { clips: out, count: n };
  }

  async function trackIndexOf(ti, fallback) { try { const i = await ti.getTrackIndex(); return typeof i === "number" ? i : fallback; } catch (e) { return fallback; } }

  // ---------- add to the timeline ----------
  // Clips on one track that touch [from, to), as { ti, s, e }.
  async function clipsBetween(seq, trackIdx, from, to) {
    const track = await seq.getVideoTrack(trackIdx);
    if (!track) return [];
    const items = await track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
    const all = await Promise.all(items.map(async (ti) => ({ ti, s: (await ti.getStartTime()).seconds, e: (await ti.getEndTime()).seconds })));
    return all.filter((x) => x.s < to - 1e-4 && x.e > from + 1e-4);
  }
  // Placing a template overwrites whatever is on that track for its whole length, so: the lowest
  // track that is clear from start to end, above everything under the playhead. Reads from the top
  // down and stops at the first track with something under the playhead (lower ones don't matter).
  // Returns the track count when only a new track would do.
  async function clearTrack(seq, from, to, above) {
    const count = await seq.getVideoTrackCount();
    let pick = count;
    for (let i = count - 1; i >= above; i--) {
      const hits = await clipsBetween(seq, i, from, to);
      if (hits.some((x) => x.s <= from + 1e-4)) break;
      if (!hits.length) pick = i;
    }
    return { track: pick, count };
  }

  // At the playhead, never on top of another clip.
  async function addToTimeline(key) {
    const project = await activeProject();
    const seq = await project.getActiveSequence();
    if (!seq || seq.name === SCRATCH) throw new Error("Open a sequence first.");
    const at = await seq.getPlayerPosition();
    const t = at.seconds, len = (L.lib.items[key] || {}).dur || 5;
    const { track: want, count } = await clearTrack(seq, t, t + len, 1);
    note(`add ${key} at ${t.toFixed(2)}s for ${len.toFixed(2)}s on V${want + 1} (tracks: ${count})`);
    let items = [];
    try { items = insertMogrt(project, seq, L.pathOf(key), at, want); } catch (e) { note("insert threw " + e); }
    if (!items.length && want >= count) throw new Error("No free video track at the playhead. Add a track above, then try again.");
    if (!items.length) throw new Error("Premiere didn't add it. Is the sequence locked?");
    const landedOn = await trackIndexOf(items[0], want);
    if (want >= count && landedOn < count) throw new Error(`Premiere put it on V${landedOn + 1}, over another clip. Undo, add a video track above, then try again.`);
    return { track: landedOn + 1 };
  }

  // ---------- previews ----------
  // A scratch sequence the size of each template: the template goes in, Premiere renders a
  // few frames, the busiest one is kept, and everything made along the way is removed again.
  const SCRATCH = "TO Graphics previews (deleted automatically)";

  // The bin behind a project item, or null. (ProjectItemType only exists from Premiere 27.)
  function binOf(it) {
    try {
      const T = ppro.Constants.ProjectItemType;
      if (T && T.BIN !== undefined && it.type !== undefined && it.type !== T.BIN) return null;
      return ppro.FolderItem.cast(it) || null;
    } catch (e) { return null; }
  }

  async function itemIds(folder, out, depth) {
    out = out || new Set();
    let items = [];
    try { items = await folder.getItems(); } catch (e) { return out; }
    for (const it of items) {
      try { out.add(ppro.ProjectItem.cast(it).getId()); } catch (e) {}
      if (depth > 0) {
        const f = binOf(it);
        if (f) await itemIds(f, out, depth - 1);
      }
    }
    return out;
  }
  const idOf = (it) => { try { return String(ppro.ProjectItem.cast(it).getId()); } catch (e) { return ""; } };
  // Removes only what making previews put in the project: the scratch sequence and the project items
  // of the templates placed in it (`mine`), then the bin Premiere made for them if it's now empty.
  // Anything else that turned up meanwhile (Tyler importing footage) is left alone.
  async function removeOwnItems(project, before, mine) {
    const root = await project.getRootItem();
    const walk = async (folder, depth, visit) => {
      let items = [];
      try { items = await folder.getItems(); } catch (e) { return; }
      for (const it of items) {
        const bin = binOf(it);
        await visit(folder, it, bin);
        if (bin && depth > 0) await walk(bin, depth - 1, visit);
      }
    };
    const remove = (kill) => {
      if (!kill.length) return;
      try { runTransaction(project, "Tidy up TO Graphics previews", () => kill.map(({ folder, it }) => folder.createRemoveItemAction(it))); }
      catch (e) { note("tidy failed " + e); }
    };
    const kill = [], left = [];
    await walk(root, 2, (folder, it, bin) => {
      const id = idOf(it);
      if (bin || !id || before.has(id)) return;
      if (mine.has(id) || it.name === SCRATCH) kill.push({ folder, it }); else left.push(it.name);
    });
    remove(kill);
    if (left.length) note(`left ${left.length} new project items alone`);
    const bins = [];
    await walk(root, 2, async (folder, it, bin) => {
      const id = idOf(it);
      if (!bin || !id || before.has(id) || !/motion graphics/i.test(it.name || "")) return;
      let inside = null; try { inside = await bin.getItems(); } catch (e) {}
      if (inside && !inside.length) bins.push({ folder, it });
    });
    remove(bins);
  }

  async function exists(path) { const e = await L.entryAt(path); return !!(e && !e.isFolder); }
  async function sizeOf(path) {
    const e = await L.entryAt(path);
    if (!e) return 0;
    try { return (await e.getMetadata()).size || 0; } catch (err) { return 0; }
  }
  async function landed(path, tries) {
    for (let i = 0; i < (tries || 16) * 5; i++) { if (await exists(path)) return true; await wait(50); }
    return false;
  }
  // The rendered frame's bytes, once Premiere has finished writing it.
  async function frameBytes(folder, name) {
    let data = null;
    for (let i = 0; i < 20; i++) {
      try { data = await (await folder.getEntry(name)).read({ format: storage.formats.binary }); } catch (e) {}
      if (data && window.TOPixels.complete(data)) return data;
      await wait(50);
    }
    return data;
  }

  async function setFrameSize(project, seq, w, h) {
    const settings = await seq.getSettings();
    const rect = await settings.getVideoFrameRect();
    rect.width = w; rect.height = h;
    await settings.setVideoFrameRect(rect);
    try { const pr = await settings.getPreviewFrameRect(); pr.width = w; pr.height = h; await settings.setPreviewFrameRect(pr); } catch (e) {}
    runTransaction(project, "Size TO Graphics preview sequence", () => [seq.createSetSettingsAction(settings)]);
  }

  async function removeTrackItems(project, seq, items) {
    if (!items.length) return;
    const editor = ppro.SequenceEditor.getEditor(seq);
    project.lockedAccess(() => {
      project.executeTransaction((compound) => {
        ppro.TrackItemSelection.createEmptySelection((sel) => {
          for (const ti of items) sel.addItem(ti, true);
          compound.addAction(editor.createRemoveItemsAction(sel, false, ppro.Constants.MediaType.ANY, false));
        });
      }, "Remove graphic");
    });
  }

  // keys: templates to make previews for. onEach(key, ok) after each one; stop() true ends early.
  async function makePreviews(keys, onEach, stop) {
    const project = await activeProject();
    const thumbs = await L.thumbsFolder();
    const dir = thumbs.nativePath;
    const before = await itemIds(await project.getRootItem(), null, 2);
    const mine = new Set();
    const prevActive = await project.getActiveSequence();
    let scratch = null, curSize = "";
    let done = 0;
    try {
      scratch = await project.createSequence(SCRATCH);
      if (!scratch) throw new Error("Premiere didn't make the preview sequence.");
      for (const key of keys) {
        if (stop && stop()) break;
        const it = L.lib.items[key];
        if (!it) continue;
        let ok = false;
        const made = [];
        try {
          const w = it.w || 1920, h = it.h || 1080;
          if (curSize !== w + "x" + h) { await setFrameSize(project, scratch, w, h); curSize = w + "x" + h; }
          const placed = insertMogrt(project, scratch, L.pathOf(key), 0, 0);
          if (!placed.length) throw new Error("insert gave nothing");
          for (const ti of placed) { try { const id = idOf(await ti.getProjectItem()); if (id && !before.has(id)) mine.add(id); } catch (e) {} }
          // Give After Effects a moment to load the template before the first frame.
          await wait(600);
          const dur = it.dur || 5;
          // Small previews: about 540px on the long side, so zoomed-in ones stay sharp.
          const scale = 540 / Math.max(w, h);
          const pw = Math.max(2, Math.round(w * scale / 2) * 2), ph = Math.max(2, Math.round(h * scale / 2) * 2);
          // A name of its own per template and version, so two templates never share a picture.
          if (!it.tid) it.tid = L.uid();
          const base = `t${it.tid}_${(it.thumbV || 0) + 1}`;
          const good = [];   // { name, at, score, crop }
          let offlineSeen = false, lastRed = null;
          const points = it.thumbAt ? [it.thumbAt] : [0.5, 0.75, 0.3];
          for (let i = 0; i < points.length; i++) {
            const at = T(Math.min(dur - 0.05, dur * points[i]));
            // Premiere shows a red Media Offline frame until the template has loaded: if that's
            // what came back (or a blank frame on the first tries), wait longer and render again.
            for (let tryN = 0; tryN < 7; tryN++) {
              const name = `${base}_${i}_${tryN}.png`, full = dir.replace(/[\/\\]+$/, "") + "/" + name;
              let r = false;
              try { r = await ppro.Exporter.exportSequenceFrame(scratch, at, name, dir, pw, ph); } catch (e) { note("frame threw " + e); }
              if (!(await landed(full, 8))) { try { r = await ppro.Exporter.exportSequenceFrame(scratch, at, full, dir, pw, ph); } catch (e) {} }
              if (!(await landed(full, 20))) { note(`no frame for ${key} at ${points[i]} (${r})`); break; }
              made.push(name);
              let look = null;
              try { look = window.TOPixels.analyse(await frameBytes(thumbs, name)); } catch (e) {}
              if (look && look.offline) { offlineSeen = true; lastRed = name; note(`${key}: offline frame, waiting (try ${tryN + 1})`); await wait(800 + tryN * 700); continue; }
              if (look && look.blank && tryN < 2) { await wait(800); continue; }
              good.push({ name, at: points[i], score: look ? look.score : await sizeOf(full) / 1000, crop: look ? look.crop : null });
              break;
            }
          }
          let best = good.reduce((a, b) => (!a || b.score > a.score ? b : a), null);
          // Still red after all that: it may just be a red template, so keep the frame anyway.
          if (!best && lastRed) { best = { name: lastRed, crop: null }; good.push(best); note(`${key}: kept a mostly-red frame (red template, or still offline)`); }
          await removeTrackItems(project, scratch, placed);
          it.previewTried = it.mtime;
          if (best) {
            // The other frames are kept too: the panel flicks through them on hover.
            const old = { thumb: it.thumb, frames: it.frames };
            it.thumb = best.name;
            it.frames = good.sort((a, b) => a.at - b.at).map((g) => g.name);
            it.crop = best.crop;
            it.thumbFor = it.mtime;
            it.thumbV = (it.thumbV || 0) + 1;
            await L.dropThumbs({ thumb: old.thumb, frames: old.frames });
            ok = true;
            done++;
          } else if (offlineSeen) note(`${key}: still Media Offline after waiting, no preview kept`);
        } catch (e) { note(`preview ${key}: ${e && e.message ? e.message : e}`); }
        for (const n of made) if (!(it.frames || []).includes(n)) { try { await (await thumbs.getEntry(n)).delete(); } catch (e) {} }
        L.save();
        if (onEach) onEach(key, ok);
      }
    } finally {
      if (prevActive) { try { await project.setActiveSequence(prevActive); } catch (e) {} }
      if (scratch) {
        if (prevActive) { try { await project.closeSequence(scratch); } catch (e) {} }
        let deleted = false;
        try { deleted = await project.deleteSequence(scratch); } catch (e) {}
        if (!deleted) note("deleteSequence failed, tidying by hand");
      }
      await removeOwnItems(project, before, mine);
    }
    return done;
  }

  // ---------- finding uses ----------
  // A graphic on the timeline carries the template's name. If the template has controls,
  // at least one of them must match too, so a renamed video clip doesn't count.
  async function componentsOf(ti) {
    const out = [];
    try {
      const chain = await ti.getComponentChain();
      const n = chain.getComponentCount();
      for (let i = 0; i < n; i++) {
        const c = chain.getComponentAtIndex(i);
        let match = "", disp = "";
        try { match = await c.getMatchName(); } catch (e) {}
        try { disp = await c.getDisplayName(); } catch (e) {}
        out.push({ c, match, disp });
      }
    } catch (e) {}
    return out;
  }
  function paramNames(c) {
    const names = [];
    let n = 0; try { n = c.getParamCount(); } catch (e) {}
    for (let i = 0; i < n; i++) { try { names.push(c.getParam(i).displayName); } catch (e) {} }
    return names;
  }

  // Every use of these templates in the open project: [{ key, seq, ti, track, start, end }].
  // Copies made before a rename are found by the template's old names, unless another template
  // has that name now.
  async function findUses(keys) {
    const project = await activeProject();
    const byName = new Map(), taken = new Set(Object.values(L.lib.items).map((x) => (x.name || "").toLowerCase()));
    for (const key of keys) {
      const it = L.lib.items[key];
      if (!it || !it.name) continue;
      for (const n of [it.name, ...(it.aliases || []).filter((a) => !taken.has(a.toLowerCase()))]) if (!byName.has(n.toLowerCase())) byName.set(n.toLowerCase(), key);
    }
    const out = [];
    for (const seq of await project.getSequences()) {
      if (seq.name === SCRATCH) continue;
      const { clips } = await videoClips(seq);
      const hits = await Promise.all(clips.map(async ({ ti, track }) => {
        let name = ""; try { name = await ti.getName(); } catch (e) {}
        let key = byName.get(String(name || "").toLowerCase());
        if (!key) { try { const pi = await ti.getProjectItem(); key = byName.get(String((pi && pi.name) || "").toLowerCase()); } catch (e) {} }
        if (!key) return null;
        const it = L.lib.items[key];
        if (it.controls && it.controls.length) {
          const all = new Set();
          for (const { c } of await componentsOf(ti)) for (const n of paramNames(c)) all.add(n);
          if (!it.controls.some((n) => all.has(n))) return null;
        }
        return { key, seq, ti, track, start: await ti.getStartTime(), end: await ti.getEndTime() };
      }));
      out.push(...hits.filter(Boolean));
    }
    return out;
  }

  // ---------- swapping in a new version ----------
  // Reads every setting of the old graphic (text, numbers, checkboxes, colours, and its
  // Motion/Opacity), places the new version in exactly the same spot and length, then puts the
  // settings back where the new version has a control with the same name. The old graphic only goes
  // once the new one is on the timeline, so a failed swap leaves it where it was.
  async function readParams(ti) {
    const out = [], effects = [];
    const comps = await componentsOf(ti);
    const seen = {};
    for (const { c, match, disp } of comps) {
      const nth = (seen[match] = (seen[match] || 0) + 1);
      effects.push({ match, nth, disp });
      let n = 0; try { n = c.getParamCount(); } catch (e) {}
      for (let i = 0; i < n; i++) {
        let p = null; try { p = c.getParam(i); } catch (e) { continue; }
        const name = p.displayName;
        if (!name) continue;
        let varying = false; try { varying = !!p.isTimeVarying(); } catch (e) {}
        if (varying) { out.push({ match, nth, name, varying: true }); continue; }
        let v = null; try { v = await p.getStartValue(); } catch (e) { continue; }
        if (v === null || v === undefined) continue;
        out.push({ match, nth, name, v });
      }
    }
    let inPoint = null; try { inPoint = (await ti.getInPoint()).seconds; } catch (e) {}
    return { params: out, effects, inPoint };
  }

  function keyframeFor(p, v) {
    // MogrtText / Color / MogrtComment objects go in as they are; plain keyframes by value.
    const tries = [];
    if (v && typeof v === "object" && "value" in v) {
      const inner = v.value;
      tries.push(inner);
      if (inner && typeof inner === "object" && "value" in inner) tries.push(inner.value);
    }
    tries.push(v);
    for (const x of tries) { try { const k = p.createKeyframe(x); if (k) return k; } catch (e) {} }
    return null;
  }

  // Effects Tyler added to the old graphic (a blur, say) that the new one doesn't have yet.
  // Returns the names of any that couldn't be added.
  async function addEffects(project, ti, effects) {
    const have = {}, lost = [];
    for (const { match } of await componentsOf(ti)) have[match] = (have[match] || 0) + 1;
    for (const { match, nth, disp } of effects) {
      if (!match || (have[match] || 0) >= nth) continue;
      try {
        const comp = await ppro.VideoFilterFactory.createComponent(match);
        const chain = await ti.getComponentChain();
        runTransaction(project, "Copy effect to new graphic", () => [chain.createAppendComponentAction(comp)]);
        have[match] = (have[match] || 0) + 1;
      } catch (e) { lost.push(disp || match); note(`effect ${match} not copied: ${e}`); }
    }
    return lost;
  }

  async function writeParams(project, ti, saved) {
    const comps = await componentsOf(ti);
    const seen = {};
    const jobs = [];
    let skipped = 0, animated = 0;
    const byKey = new Map(saved.map((s) => [`${s.match}#${s.nth}#${s.name}`, s]));
    for (const { c, match } of comps) {
      const nth = (seen[match] = (seen[match] || 0) + 1);
      let n = 0; try { n = c.getParamCount(); } catch (e) {}
      for (let i = 0; i < n; i++) {
        let p = null; try { p = c.getParam(i); } catch (e) { continue; }
        const s = byKey.get(`${match}#${nth}#${p.displayName}`);
        if (!s) continue;
        if (s.varying) animated++; else jobs.push({ p, v: s.v });
      }
    }
    const actionFor = ({ p, v }) => {
      const k = keyframeFor(p, v);
      if (!k) throw new Error("no keyframe for this value");
      return p.createSetValueAction(k, true);
    };
    let copied = 0;
    if (jobs.length) {
      // Those that can't be made are left out; the rest go in as one undo step.
      let ready = 0, left = 0;
      try {
        runTransaction(project, "Copy settings to new graphic", () => {
          ready = left = 0;
          const out = [];
          for (const j of jobs) { try { out.push(actionFor(j)); ready++; } catch (e) { left++; } }
          return out;
        });
        copied = ready; skipped += left;
      } catch (e) {
        // One bad value spoils the batch: try them one by one.
        for (const j of jobs) { try { runTransaction(project, "Copy setting", () => [actionFor(j)]); copied++; } catch (e2) { skipped++; } }
      }
    }
    return { copied, skipped, animated };
  }

  // Snapshot of where the other clips on a track start, to spot an insert that shoved them along.
  async function trackStarts(seq, trackIdx) {
    const track = await seq.getVideoTrack(trackIdx);
    const m = [];
    for (const ti of await track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false)) {
      m.push({ ti, s: (await ti.getStartTime()).seconds });
    }
    return m;
  }

  async function swapOne(project, use) {
    const { seq, ti, track, key, start, end } = use;
    const old = await readParams(ti);
    const len = (L.lib.items[key] || {}).dur || 5;
    const others = (await trackStarts(seq, track)).filter((x) => x.s > start.seconds + 1e-4);
    const nextStart = others.length ? Math.min(...others.map((x) => x.s)) : Infinity;
    // When the new version's own length would run into the next clip on this track, it goes in on a
    // clear track above, gets trimmed, and is then copied down.
    const roomy = nextStart >= start.seconds + len - 1e-3;
    const { item, moved } = roomy ? await swapInPlace(project, use, others) : await swapViaTop(project, use, len);
    const effects = await addEffects(project, item, old.effects);
    const res = await writeParams(project, item, old.params);
    let trimmed = false;
    if (old.inPoint !== null) { try { trimmed = Math.abs((await item.getInPoint()).seconds - old.inPoint) > 0.05; } catch (e) {} }
    note(`swapped ${key} in ${seq.name} V${track + 1} at ${start.seconds.toFixed(2)}s: ${res.copied} copied, ${res.skipped} skipped, ${res.animated} animated, ${effects.length} effects lost`);
    return Object.assign(res, { effects, trimmed, moved });
  }

  // Straight over the old one: placing a template overwrites what's under it.
  async function swapInPlace(project, use, others) {
    const { seq, ti, track, key, start, end } = use;
    const placed = insertMogrt(project, seq, L.pathOf(key), start, track);
    if (!placed.length) throw new Error("Premiere didn't place the new version");
    // If Premiere pushed clips along instead of overwriting, the old one is still there whole:
    // take it out and move the later clips back.
    const fixes = [];
    for (const o of others) {
      let now = o.s; try { now = (await o.ti.getStartTime()).seconds; } catch (e) {}
      if (Math.abs(now - o.s) > 1e-3) fixes.push({ ti: o.ti, shift: now - o.s });
    }
    if (fixes.length) await removeTrackItems(project, seq, [ti]);
    if (fixes.length) {
      note(`moved back ${fixes.length} clips`);
      try { runTransaction(project, "Put clips back", () => fixes.map((f) => f.ti.createMoveAction(ppro.TickTime.createWithSeconds(-f.shift)))); }
      catch (e) { note("move back failed " + e); }
    }
    // A longer old graphic leaves its tail behind the new one.
    const now = await trackStarts(seq, track);
    const tail = now.filter((x) => x.s > start.seconds + 1e-3 && x.s < end.seconds - 1e-3 && !others.some((o) => Math.abs(o.s - x.s) < 1e-3));
    if (tail.length) await removeTrackItems(project, seq, tail.map((x) => x.ti));
    const hit = now.find((x) => Math.abs(x.s - start.seconds) < 1e-3);
    const item = hit ? hit.ti : placed[0];
    try { runTransaction(project, "Match graphic length", () => [item.createSetEndAction(end)]); }
    catch (e) { note("set end failed " + e); }
    return { item, moved: false };
  }

  async function swapViaTop(project, use, len) {
    const { seq, ti, track, key, start, end } = use;
    const spare = await clearTrack(seq, start.seconds, start.seconds + len, track + 1);
    const placed = insertMogrt(project, seq, L.pathOf(key), start, spare.track);
    const tmp = placed[0];
    if (!tmp) throw new Error("no spare track above for the new version");
    const tmpTrack = await trackIndexOf(tmp, spare.track);
    if (tmpTrack !== spare.track && tmpTrack < spare.count) throw new Error(`Premiere put the new version on V${tmpTrack + 1} instead`);
    runTransaction(project, "Match graphic length", () => [tmp.createSetEndAction(end)]);
    await removeTrackItems(project, seq, [ti]);
    try {
      const editor = ppro.SequenceEditor.getEditor(seq);
      runTransaction(project, "Place new graphic", () => [editor.createCloneTrackItemAction(tmp, T(0), track - tmpTrack, 0, true, false)]);
      const hit = (await trackStarts(seq, track)).find((x) => Math.abs(x.s - start.seconds) < 1e-3);
      if (hit) { await removeTrackItems(project, seq, [tmp]); return { item: hit.ti, moved: false }; }
    } catch (e) { note("copy down failed " + e); }
    // Couldn't copy it down: the new one stays, right place and length, on the track above.
    return { item: tmp, moved: true };
  }

  async function swapUses(uses, onEach) {
    const project = await activeProject();
    const sum = { done: 0, failed: 0, copied: 0, skipped: 0, animated: 0, moved: 0, trimmed: 0, effects: [] };
    for (const u of uses) {
      try {
        const r = await swapOne(project, u);
        sum.done++; sum.copied += r.copied; sum.skipped += r.skipped; sum.animated += r.animated;
        if (r.moved) sum.moved++;
        if (r.trimmed) sum.trimmed++;
        sum.effects.push(...r.effects);
      } catch (e) { sum.failed++; note("swap failed " + (e && e.message ? e.message : e)); }
      if (onEach) onEach(u);
    }
    return sum;
  }

  window.TOPremiere = { addToTimeline, makePreviews, findUses, swapUses, log, SCRATCH };
})();
