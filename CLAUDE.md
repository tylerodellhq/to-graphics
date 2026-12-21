# TO Graphics (Premiere Pro UXP panel)

Tyler's replacement for Premiere's Graphics Templates panel. Same setup as Something Something HQ:
UXP, manifest v5, Premiere 25.6+, updates through Creative Cloud (.ccx).

- `plugin/` is the plugin exactly as packed into `TOGraphics.ccx` (manifest.json at its root).
- `python3 build.py "<notes>"` packs it and writes `latest.json`. The panel reads
  `https://raw.githubusercontent.com/tylerodellhq/to-graphics/main/latest.json` on open and offers the
  update when `version` is higher than the installed one, so the repo must be public.

## Every change pushed to main
1. Bump `version` in `plugin/manifest.json`.
2. `python3 build.py "<one plain-English line for Tyler>"`, then commit `TOGraphics.ccx` and `latest.json` with the code.
3. Add the change to `CHANGELOG.md`.
4. `node --check` every .js file, and render `plugin/index.html` headless with mocks before pushing:
   a broken push breaks the panel on Tyler's Mac.

## How it works
- Templates = the .mogrt files in Premiere's local templates folder (`SequenceEditor.getInstalledMogrtPath()`,
  normally `~/Library/Application Support/Adobe/Common/Motion Graphics Templates`). Premiere's built-in
  templates live elsewhere, so they never show.
- Panel data (clients, types, hidden, favourites, previews) lives in `<that folder>/.to-graphics/`
  (`library.json`, `thumbs/`), so it survives reinstalls. Keyed by the file's path in the folder.
- Each .mogrt is unzipped with fflate (lib/) to read `definition.json`: name, frame size (shape), length,
  control names. Captioneer templates mention Captioneer in definition.json or project.aegraphic; they
  are hidden unless Settings > Show caption templates is on.
- library.json is written with a spare copy (`library.latest.json`) and five daily backups. If it can't be read, nothing is saved
  and the panel retries. A template missing from the folder for 12s moves to `gone` (kept 30 days) and is restored if the file returns.
- Actions (`create*Action`) must be created inside `lockedAccess` (Premiere 26.3+): use `runTransaction`, whose build() runs in there.
- Placing a template overwrites its track for its whole length: always go through `clearTrack`.
- Previews: a scratch sequence ("TO Graphics previews (deleted automatically)") is sized to each template,
  the template is inserted, `Exporter.exportSequenceFrame` renders frames at 50/75/30%; the busiest is the preview and all
  are kept for hover. `crop` is where the graphic sits in the frame. Only the scratch sequence and its own items are removed.
- New version: when a template's file changes (AE export with the same name, Add with a clash, or
  More > Choose new version), a bar offers to swap it into the open
  project: for every timeline item named like the template or its old names (and sharing a control name), the new
  one is placed at the same start/track before the old one goes, trimmed to the same end, and its settings copied by component +
  param display name. Keyframed settings are left at the new defaults.
- Rename (More): rewrites capsuleName in definition.json + renames the file, and re-stamps it so it is not seen as a new version.
- UXP has no drag and drop, so templates are added with Add (file picker) or straight from AE.

## Design (1.1.0 pass)
Tyler Odell Creative colours: Night background, Bone text, Wasabi (#E9F056) for the main action and
selection, Sky (#8FCAFF) only for "Updated". One Wasabi button per area. TO Grit (fonts/) for headings,
Archivo for text. Filters must wrap or be dropdowns: never clip text or scroll sideways (Tyler hated it).

## Don't
- Never put client names in code or anything pushed: they live only in library.json on Tyler's Mac.
