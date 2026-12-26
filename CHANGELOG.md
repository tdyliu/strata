# Changelog

## v0.14.0 — OneDrive in the web app, more for plugins (unreleased)
- The web app can sync with OneDrive, like the installed apps: sign in under Settings > Sync and turn sync on for each folder. Microsoft asks a browser to sign in again about once a day; until then your notes stay on the device.
- Plugins can have a panel with their own options, act on each stroke as you draw it, and read, add, move and remove pictures (Strata asks first). A new stroke can copy the brush of another.
- Two more example plugins: Arrows (adds arrowheads to the lines you draw) and Picture tools.
- The switch to sync a folder is beside the folder's name in the library.
- Saving a big note waits until you lift the pen.
- Page thumbnails update when you move or recolour ink.

## v0.13.0 — Plugins, and sharing from the web app (2026-12-23)
- Plugins: Settings > Plugins adds page templates, colour palettes, commands, and import and export formats from a `.strata-plugin` file. Before you add one, Strata shows what it can do. Its code runs in a sandbox with no internet, files or other notes, only when you use it, and one undo takes back what it changed. docs/PLUGINS.md explains how to write one.
- Three example plugins to add with a tap: Study pages (narrow, wide and engineering rulings, and a colour-blind safe palette), Graph tools (draw axes, smooth ink) and Text files (open .txt and .md, export typed text as Markdown).
- The web app can share a note for live editing, by link, code or QR code, like the installed apps. It needs the internet: a browser can't host on Wi-Fi alone. Settings > Sharing has the options.
- Web app: files you import keep their name as the title, without a number in front.

## v0.12.0 — Web app for iPad and iPhone, laser pointer (2026-12-14)
- The version number is at the bottom of Settings in every build; the web app also shows when it was built.
- Web app: says when a new version is ready and reloads onto it (an installed web app has no address bar to refresh). Settings also has a Reload button.
- Floating eraser button for pens whose erase gestures don't reach Strata (Apple Pencil in Safari): tap to switch, hold to erase while you write, drag to move it. Shown automatically in the web app on touch screens; Settings > Input can always show or hide it.
- Laser pointer (toolbar, or P): marks that fade away and never become ink. Three styles (a mark that fades when you lift, the default; a fading trail; a dot), two looks (neon, with a white core, or solid colour) and five colours; tap the laser button again to choose. People in a shared note see each other's laser, and view-only guests can point too.
- Strata runs as a web app at https://tdyliu.github.io/strata/: add it to the Home Screen on an iPad or iPhone (or install it from Chrome or Edge) and it opens offline and keeps notes on the device, with the library, bin, import and export. Sync and the notes folder stay in the installed apps; see docs/WEB-APP.md for what a web app can't do.

## v0.11.0 — OneDrive sync and live notes between your devices (2026-12-12)
- A synced note open on two of your devices is live: strokes and cursors show on the other as you draw, without sharing it first. Settings > Collaboration > Live editing between my devices turns it off on a device; notes you shared stay live.
- Brush size shows in millimetres (0.05 mm steps for fine pens) and opacity in percent, under the toolbar's sliders and on the tool wheel's knobs. The wheel's size and opacity arcs slow down when you drag away from them, like the sliders.
- Fingers work again a quarter second after the pen lifts, instead of up to 2 seconds when the pen stayed near the screen. Settings > Input > Ignore fingers after the pen changes the wait (0 to 1 s).
- The key that lets your devices into a live note is kept apart from the note, so sending someone a `.strata` file never lets them join. Notes with a key inside lose it when you open them.
- The pen no longer drifts off the mark toward the edges after the window is resized or the tablet turned with the notes list open.
- Ink no longer blinks out for a moment while you write.
- Ink keeps up with fast pens: a pen sending hundreds of updates a second no longer floods the graphics chip.
- Fingers pan and zoom again on touchscreens that report the same size for every touch.
- Better palm rejection: touches are ignored while the pen draws or hovers and for a moment after, a palm settling on the page no longer pans or zooms it, a touch that spreads into a palm stops counting, and the page goes back if a palm moved it just before the pen landed.
- New app icon: three ink strokes stacked like layers. On Android it fits any icon shape and supports themed icons.
- Sync with OneDrive: sign in through your browser in Settings > Sync. Strata can only open its own folder there (Apps/Strata).
- Folders and notes synced on one device appear on the others by themselves. Single notes can sync on their own, from the note's menu.
- Sync now button in the library, or pull the list down.
- Notes can share a title, and new notes are just "Untitled"; a hidden ID tells them apart.
- Renaming or moving a synced note carries over to other devices, even while it's open there.
- Menus and lists stay where you scrolled them.
- Accent colours, page layouts, quick brush swap on the tool wheel, and a tidier library.

## v0.10.3 — Tablet polish and joining fixes (2026-12-11)
- Fixes from use on a tablet, and for joining shared notes. The signaling server for live collaboration is running.

## v0.10.2 — Phase 10c: WebGPU renderer (2026-12-10)
- New setting in Settings > Display: Renderer (Automatic, WebGPU, WebGL2), with a line saying which one is drawing and why. A change applies at once; your note, view and tool stay.
- Automatic uses WebGPU only where it draws the same as WebGL2 (a quick check the first time on each graphics card and version) and doesn't make pen ink appear later. On Windows, WebGL2 shows ink about a frame sooner, so Automatic keeps WebGL2 there; choose WebGPU yourself to try it.
- If the graphics device is lost, Strata reconnects; if it can't, it switches to WebGL2 without losing anything.
- Faster full redraws on both renderers: strokes that don't overlap are drawn in batches (10,000-stroke page: 28 to 20 ms on WebGL2).
- Exports, prints and thumbnails always draw with WebGL2.

## v0.10.1 — Phase 10b: dark theme, paper, importing (2026-12-10)
- Dark theme: Settings > Appearance > Theme (System, Light, Dark) and Dark shade (Dim, Dark, Black). No light flash at start; the desktop title bar follows.
- Plain white pages turn dark in the dark theme, and their ink flips to stay readable ("Adjust page colour for dark theme", also in Page setup). Colours keep their hue, and highlighters stay bright. Exports and prints always use the real colours.
- Paper colours like Samsung Notes: None, off-white, cream, legal yellow, pale blue, green, pink, grey, kraft brown, dark, and textured papers (crumpled, kraft, recycled, parchment, linen) that also export to PDF and SVG.
- Import notes from Xournal++ (.xopp, .xoj), Saber (.sbn2) and Rnote (.rnote) as editable ink, with a short note on anything that couldn't come across. For GoodNotes, Samsung Notes, OneNote and Notability, the welcome screen explains how to export a PDF and bring it in. Library options > Import…
- First start shows a welcome screen with Import files and Skip; "Show welcome again" at the bottom of Settings brings it back.
- New note is a split button: tap for your default (Pages, set in Settings > Storage), the arrow or a long press for Pages or Canvas. Ctrl+Shift+N makes the other kind. Page setup can convert a note to Canvas or back to Pages.
- Settings > Storage: what happens when a new note's name is taken (add a number, or replace the old note, which goes to the bin; a note open in another tab is never replaced). "When Strata opens" moved here from the library.

## v0.10.0 — Phase 10a: performance (2026-12-10)
- Pages with 10,000 strokes and large infinite canvases pan and zoom at the display's full rate (120 Hz on the test laptop, up from about 70).
- Erasing and undoing redraw only the spot that changed; on long notes they went from about a third of a second to a few milliseconds.
- Long notes open about 3x faster and use far less memory: ink is prepared only for pages near where you are looking.
- Strokes that are tiny on screen (far zoomed out) are drawn with less detail, which you can't see at that size. Exports always use full detail.
- Notes open where you left off (Settings > Storage > Opening notes; on by default, remembered on this device only).
- Opening a large note moves less data inside the app; a 21 MB note opens about 90 ms sooner.
- New setting in Settings > Display: "Rough preview while moving" shows a blurry version of nearby ink instead of blank paper while the sharp picture catches up. It uses up to 8 MB of graphics memory; turn it off on very weak devices.

## v0.9.0 — Phase 9: live collaboration (2026-12-10)
- Share a note live: Share in the toolbar makes a link (copied in one tap), an 8-character code and a QR code. People join in Strata or in any browser, see each other's cursors and strokes as they draw, and their names in the presence bar.
- Links can be view only or edit, and expire after an hour, a day, a week or never. For editors you choose what they may add: ink and handwriting, text, images and pasting, pages, and whether they can change others' work. Change a guest's permissions or remove them from the presence bar; stop a link, or "Reset sharing" to stop every link and guest at once.
- Peer to peer: notes travel directly between devices and never through a server. On the same Wi-Fi it works with no internet at all.
- Guests can't save the note unless the link allows "Save a copy"; the note stays with the people who have the file. For lasting access, share the folder (phase 7 sync).
- Settings > Collaboration: join and host (default), join only, or off (nothing loads, for slower devices); show cursors; how many people may join; a custom signaling server (`server/` has a Docker image).

## v0.8.0 — Phase 8: in-app updates (2026-12-10)
- Strata updates itself from GitHub Releases. Settings > Updates: download and install automatically (default), tell me when there's an update, or don't check; check daily (default), weekly or monthly; Stable or Beta channel; Check now.
- Checks happen at most once per chosen interval, the app's start included. A failed check (offline) tries again within the hour.
- Desktop: the update downloads in the background, its signature is checked, and it installs when you quit, after your notes are saved. "Restart to update" applies it right away.
- Android: the APK downloads in the background and is checked against GitHub's SHA-256; one tap opens the system installer. The first time, Android asks you to allow installs from Strata. Downloads wait for Wi-Fi unless "Download updates on mobile data" is on (tap "Waiting for Wi-Fi" to download anyway).
- No pop-ups: update news is a small button beside the save status (and in the library), hidden while you draw.

## v0.7.0 — Phase 7: sync and revision history (2026-12-10)
- Sync with a WebDAV server (Nextcloud, ownCloud, Synology and others): server address, user name and an app password in Settings > Sync, with Test connection. The password is kept in Windows Credential Manager or the Android Keystore.
- Sync is off until you turn it on per folder (the folder's menu, or "Sync the notes in this folder" in the library options for loose notes). Folders and notes show a small cloud: synced, syncing, waiting or offline, or a problem.
- Edits to the same note on two devices merge: nothing is lost. Ink from another device appears in an open note within seconds, waits while the pen is down, and isn't undone by Ctrl+Z. PDFs and other files changed on both sides keep both, as "name (conflict <device> <date>)".
- Offline changes wait in a queue and upload when the server is back. Deletes go to the server's `.strata-trash` for 30 days, and to the library bin on other devices; an edit on one device beats a delete on another.
- Revision history (Ctrl+H, or the page manager): scrub a timeline of saved revisions on the page, then Restore (one undo step) or Save as copy (a new note next to this one). Each revision shows when and on which device it was made.
- The notes folder moves out of Documents (which OneDrive may sync) to `Strata` in your home folder on first start; open tabs follow. Settings > Storage changes it.
- Notes now carry an identity, so two different notes with the same name never merge.
- OneDrive and Google Drive sync come after phase 10.

## v0.6.1 — Phase 6b: objects (2026-12-09)
- Text boxes (T): tap or drag a width and type. Font, size, colour, alignment, bold and italic per box. Pasted text becomes a text box.
- Images: insert or paste, then crop from any edge.
- Sticky notes: tap to fold and unfold; they sit above the ink.
- The lasso selects objects too: move, scale, rotate, recolour, duplicate, change layer, delete, edit text.
- Convert selected ink to an image (200 dpi, 300 at High quality).
- Objects appear in thumbnails and every export. Universal PDF text is real, searchable text; Strata PDF reopens with objects editable.
- Closing an untitled note that holds only objects now asks before discarding it.

## v0.6.0 — Phase 6a: PDFs (2026-12-08)
- Open PDFs (also with "Open with" on Windows, macOS, Linux and Android) and write on them. Password-protected PDFs ask for the password.
- Select and copy a PDF's text, and highlight it. Fill in PDF forms.
- Signatures: draw and keep up to 8, then place one on the page and move it with the lasso.
- Redaction marker: solid black ink, for covering content in a flattened copy.
- Add pages to a PDF to finish a worksheet: blank pages use the default template, and the page style menu changes any page to another template, a clean copy of a page, a page from another PDF, or an image.
- Each folder can have its own default template for new notes and pages; subfolders inherit it.
- PDFs save in place as Strata PDFs: they look right in any PDF viewer, and reopen in Strata with the ink, layers and highlights still editable. If redaction marks are present, Strata warns that the content is still underneath and offers a redacted copy.
- Save a copy as Strata PDF, Universal PDF (everything drawn into the page, forms flattened) or Flatten & redact (every page a picture; nothing survives under your marks), or as a `.strata` note.
- Export (Ctrl+E, the save menu, or the page manager for selected pages): PDF in all three kinds, PNG (optionally transparent), JPEG, SVG, Photoshop (PSD) and OpenRaster with layers, and a `.strata` copy.
- Files opened from the system now show over the library instead of behind it.
- Settings open over a note (the sliders button by undo, or Ctrl+,) so changes show on the page as you make them. Interface size is now a 80–150% slider; it and the toolbar size preview live while dragged and save on release.
- Notes are now format 4. Notes from v0.5 and earlier open unchanged.

## v0.5.0 — Phase 5 (2026-12-08)
- Layers on every page: add, hide, lock, rename, set opacity, drag to reorder, and delete. Drawing on a locked or hidden layer shows a lock or eye on the layers button instead of drawing.
- Lasso: circle ink to select it, then move, scale (Shift for non-uniform), rotate (Shift snaps to 15°), recolour, change brush, duplicate, move to another layer, or delete. Undo puts it back exactly.
- Draw a shape and hold still: it snaps to a line, arc, circle, ellipse, rectangle or polygon, and keeps handles you can drag. Snap delay and editable shapes are options.
- Touch gestures: two-finger tap undoes, three-finger tap redoes, two fingers held then dragged sideways scrub through undo. Rotation snaps to right angles. A resting palm is ignored. Fingers can draw, navigate, or draw until you use a pen.
- Tool wheel: your quick brushes as live samples around the active one, with size and opacity arcs, recent colours, and undo and redo. Open it by holding a finger, right-clicking, pressing Tab, or pressing the pen's side button while hovering (on Android, and on desktops whose pens report it). It can also stay pinned in a corner.
- Colour picker with HSL, RGB and hex, the last 12 colours you drew with, and your own palettes. Brush opacity.
- The toolbar docks to any edge, collapses, and resizes: drag the tab on its edge (70–130%, default sized like Samsung Notes). Interface size (Compact, Standard, Large, Larger) scales every control and panel, not the ink.
- The toolbar docks to any edge of the window and collapses to the active brush.
- Keyboard shortcuts for every tool and action, all remappable in Library options.
- The pen's side button can erase by cutting, erase whole strokes, lasso, or do nothing.
- Notes are now format 3. Notes from v0.4 and earlier open unchanged.

## v0.4.0 — Phase 4 (2026-12-07)
- A full brush engine. Brushes have a tip (soft or hard, round or flat, or an image), spacing, scatter, jitter, paper grain, a stabilizer, taper, and dynamics driven by pressure, tilt or speed.
- 15 built-in brushes: five pencils (2H to 6B), fineliner, ballpoint, fountain pen, marker, highlighter, airbrush, watercolour, chalk, an eraser that cuts strokes and one that deletes whole strokes.
- Brush picker: tap the active brush on the rail. Six quick slots, sets, duplicate, and add or remove quick slots.
- Brush editor with a scratch pad that redraws as you change settings. Import an image as a tip or grain. Reset a changed built-in brush.
- The eraser cuts through strokes where it passes, and one undo restores them. The pen's side button and eraser end cut too, or delete whole strokes if you choose that in Library options.
- Notes keep a copy of every brush they use, so ink never changes when you edit a brush, and notes look the same on another device.
- Brush packs: import and export `.strata-brushes` files.
- Brush image quality option: Standard (faster, less memory) or High detail.
- Frame rate option: the highest your display allows (the default), or a lower cap to save battery. Pen ink is never capped.
- Sliders keep following your pen or finger when it leaves the track, and move more finely the further away you go.
- Notes from v0.3 open unchanged.
- Fixed: notes didn't save on Android.
- Erasing part of a scattered or textured stroke keeps the texture of what remains.
- A damaged brush library is kept as a backup instead of being lost.

## v0.3.0 — Phase 3 (2026-12-07)
- Library home: your `Documents/Strata` folder, with nested folders, colour tags, pins, tags, search across titles and tags, sorting (last edited, created, name), and a page or list view. Each note shows its first page, and notes with more pages show stacked sheet edges.
- Folders are real folders, so Explorer and OneDrive show the same tree. Rename, move and delete notes and folders. Open tabs follow a rename or a move.
- The bin keeps deleted notes and folders for 30 days. Restore puts them back where they were, recreating the folder if it's gone.
- Pages: notes have pages stacked top to bottom (A4, Letter, A5 or a custom size, portrait or landscape), or one infinite canvas, or one endless scrolling page. Ink stays inside its page.
- Templates: blank, lined, grid, dots, Cornell and music, drawn crisp at any zoom. Paper colours: white, drafting film, cream and dark.
- Page manager: page thumbnails, tap to jump, drag (or Alt + arrows) to reorder, select several, add a page with a template, duplicate, delete, and move pages to another note. Page Up and Page Down step through pages.
- Notes save a thumbnail per page.
- Start option: when Strata opens, reopen the notes you had open, show the library, or start a new note. Closing the last tab shows the library.
- Files from v0.2 open as an infinite canvas, as they were drawn.

## v0.2.0 — Phase 2 (2026-12-07)
- Notes save as `.strata` files: a zip with a manifest, the Yjs document and revision snapshots. The format is documented in `docs/FORMAT.md`.
- Tabs: several notes open at once, each with its own undo and view. Drag to reorder, middle-click or Ctrl+W to close, Ctrl+Tab to switch. A dot marks unsaved work.
- Ctrl+N, Ctrl+O, Ctrl+S and Ctrl+Shift+S, plus an Open menu with recent files.
- Autosave: saved notes write themselves 2 s after an edit. Untitled notes are kept in a recovery folder and come back after a crash.
- A save-status cloud next to the tabs shows Saved, Saving…, Unsaved changes, Not saved to a file yet, or Couldn't save. Its menu has the autosave switch and Save now.
- Notes save to `Documents/Strata` without asking where. New notes autosave there after the first stroke. "Save a copy as" picks another place.
- Closing a tab or the window with unsaved work asks: Save and close, Don't save, or Cancel. Cancel when closing the window keeps every tab open.
- Double-click or "Open with" on a `.strata` file opens it, in a new tab if Strata is already running. On Android, Strata takes "Open with" and "Share to".
- Custom pressure curves: add, drag and remove points on a live graph. A dot shows the pen's current pressure on the curve.
- "Set from my writing": write normally, firmly and lightly, and the curve fits itself to your hand.

## v0.1.0 — Phase 1 (2026-12-07)
- Full-screen WebGL2 canvas on a low-latency (desynchronized) context. Pen, touch and mouse input uses coalesced and predicted events.
- Three brushes: pen (pressure sets width), pencil (pressure sets darkness, tilt widens, paper grain) and marker (flat, multiplies over ink).
- Navigation: pan, zoom and rotate with two fingers, the wheel or the keyboard. Rotation snaps upright. A chip resets the view.
- Palm rejection: once a pen is used, fingers only navigate.
- A stroke eraser (tool, pen eraser end or side button), plus undo and redo.
- Adjustable pressure response (firmer to softer, with a live curve). The default is a soft curve that reaches full width easily.
- A latency HUD (F3) and `scripts/measure-latency.mjs`.

## v0.0.1 — Phase 0 (2026-12-07)
- Monorepo: Tauri 2 app (Svelte 5), `strata-format` and `strata-sync` crates, docs.
- CI: rustfmt, clippy, cargo test, svelte-check, and a Playwright smoke test on every PR.
- Release on `v*` tags: Windows, Linux, macOS, and signed Android APK/AAB, plus the updater `latest.json`.
