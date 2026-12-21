# TO Graphics changes

## 1.2.0
Safety:
- Add never lands on another clip: it checks the template's whole length, picks a clear track, and says so if there isn't one.
- Previews only tidy up after themselves, so anything imported while they render stays in the project. Add and Update wait until they're done, and there's a Stop button.
- Clients, favourites and types survive a bad read, are backed up daily, and come back if a template's file disappears and returns.
- Update puts the new version in before the old one goes, copies text the way current Premiere needs, and carries added effects over. It says what it couldn't copy.
- Renaming can't overwrite another template, and Update still finds copies made under the old name. "Choose new version" keeps the name.
- Closing "Already in your templates" means Skip. Each template has its own preview file.

Faster to use:
- Previews zoom in on the graphic (Settings to turn it off); the whole frame shows when you choose one. Hover flicks through three frames once a preview has been remade.
- Cmd-click or Shift-click to choose several and move them to a client, set a type or hide them.
- Opens on the client in the project's name, or the last one used. Recently used row at the top.
- Search with the keyboard: up/down to choose, Enter to add, Esc to clear.
- Nothing renders or pops up on its own: new versions and missing previews wait in a bar.
- The top button is now Import, so it isn't confused with Add. Fainter text is easier to read, and very small panels keep room for the templates.

Faster to run:
- Shows straight away on opening, keeps previews loaded, checks the folder less often when nothing is changing, and asks Premiere far fewer questions.

## 1.1.6
- Pop-ups really are dark all the way down now, with their buttons along the bottom (1.1.4 left a grey strip and a gap).

## 1.1.5
- Settings opens by clicking Tyler Odell Graphics at the top. The gear button is gone.

## 1.1.4
- Pop-ups are dark all the way down: no more grey strip under short ones like "Already in your templates".

## 1.1.3
- Buttons renamed to just Add and Update.

## 1.1.2
- Preview size (Small / Medium / Large) moved into Settings, so the top bar is just search and type.

## 1.1.1
- Pop-up windows are roomier and scroll instead of cutting text off. No Done buttons: close them with the window's own close button.

## 1.1.0
- Design pass to the brand guidelines: Tyler Odell + Wasabi pill header, TO Grit headings, Archivo text, Night/Bone/Wasabi only.
- Cleaner layout: client chips wrap (no cut-off or sideways scrolling), type and shape filter is one dropdown, S/M/L size switch, empty clients hidden, no ratio badges (the shape shows it), stars only on hover or when favourited.
- Template details: client and type are two dropdowns instead of a wall of chips.

## 1.0.6
- Previews are drawn at each template's real shape: 9:16 ones are tall and thin like the comp, with no black box around them.

## 1.0.5
- Simpler client window: just the name. Auto-sorting is one plain line with a Change link, and it's learnt when you move a template into a client.

## 1.0.4
- Rename clients: Settings > Clients, the Rename chip next to the chosen client, or click the chosen client again. (Double-click never worked: the chips redraw on the first click.)

## 1.0.3
- Rename templates from More (or double-click the name): changes the name Premiere shows and the file name; client, type and preview stay.

## 1.0.2
- Previews wait for the template to load: a red Media Offline frame is spotted and rendered again, and the busiest real frame is kept (previews are now PNGs). Old previews are remade once.
- Client headings show names exactly as typed (no forced capitals).

## 1.0.1
- Star on each preview for favourites, Small/Medium/Large preview size, Show in Finder, Open folder, and Remove from my templates (a copy is kept in .to-graphics/removed).

## 1.0.0
- First version: your templates sorted by client (auto from names like "AC …"), filters by type and shape,
  real previews rendered by Premiere at each template's own shape, Captioneer and hidden templates kept out
  of the way, add at the playhead, Add button for .mogrt files, new versions swapped into the open project
  with text and settings kept, updates through Creative Cloud.
