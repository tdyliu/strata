# Architecture

_Kept current each phase. Last updated: phase 3._

## Processes
```
┌──────────────── WebView (app/src) ────────────────┐
│ Svelte UI chrome · WebGL2 canvas + brush engine   │
│ Yjs doc (source of truth for ink, pages, layers)  │
└───────────────▲───────────────────────────────────┘
                │ Tauri IPC (commands + events)
┌───────────────┴──── Rust core (app/src-tauri) ────┐
│ file I/O · .strata container (crates/strata-format)│
│ sync providers (crates/strata-sync) · thumbnails   │
│ updater · OS integration (file assoc, intents)     │
└────────────────────────────────────────────────────┘
```

## Components (status)
| Area | Location | Status |
|---|---|---|
| App shell | `app/src-tauri/src/lib.rs` | phase 2: document open/save (framed bytes), recovery folder, startup and single-instance file hand-off |
| Library | `app/src-tauri/src/library.rs`, `app/src/lib/doc/library.svelte.ts`, `components/Library.svelte` | phase 3: folders, sidecar metadata, bin, thumbnails |
| Pages | `app/src/lib/doc/paper.ts`, `templates.ts`, `thumbs.ts`, `components/PageManager.svelte` | phase 3: page setup, stacked layout, template registry, page manager |
| Frontend shell | `app/src/routes/+page.svelte` | phase 5: canvas, dockable tool rail, tab strip, undo/redo, view chip, latency HUD (F3 or `?hud`), keyboard commands, tool wheel |
| Documents | `app/src/lib/doc/` | phase 2: Yjs `NoteDoc`, `Tabs` store (open, save, autosave, recovery, recents), IPC framing |
| Ink engine | `app/src/lib/ink/` | phase 5: see "Ink engine" and "Gestures, shapes, selection, layers" below |
| Brushes | `app/src/lib/brush/`, `app/src-tauri/src/brushlib.rs`, `components/BrushPicker.svelte`, `BrushEditor.svelte` | phase 4: see "Brush engine" below |
| Format | `crates/strata-format` | phase 5 (format 3): zip container read/write, version check and migrations. Spec: `FORMAT.md` |
| Sync | `crates/strata-sync` | provider enum only |
| Collab signaling | `server/` (Worker, Node), `app/src-tauri/src/lan_signal.rs` | phase 9: introduces peers only, stores no notes |

## Build & release
- `Cargo.toml` at the root is a workspace containing the app crate and `crates/*`, with a shared release profile.
- The Android project is generated into `app/src-tauri/gen/android` and committed, so the manifest (intents) and signing can be customized. Release signing reads the gitignored `gen/android/keystore.properties`, which CI writes from secrets.
- The updater pubkey and endpoint live in `tauri.conf.json`. `tauri.release.conf.json` turns on `createUpdaterArtifacts` only in CI, so local builds don't need the private key.

## Ink engine (phase 1)

`pointer events -> OneEuro filter (screen px) -> world coords -> StampEmitter -> Renderer`

- `engine.ts`: the input pipeline. It handles coalesced and predicted pointer events, pen, touch and mouse routing, palm rejection, pinch, pan, zoom and rotate, the eraser and undo. On a desynchronized canvas it presents directly from `pointermove`.
- `filter.ts`: the One Euro filter. It smooths in screen space, so the feel doesn't depend on zoom.
- `brushes.ts`: brush definitions, the pressure curve and `StampEmitter`. The emitter places evenly spaced `[x, y, r, a]` stamps in world units and carries the leftover distance across input segments.
- `renderer.ts`: WebGL2. Each stroke is stamped into an R8 scratch target with `MAX` blending, so overlaps never darken. It is then composited once in the stroke colour, with normal or multiply blending. Committed strokes live in a screen-sized layer texture, rebuilt on view change, undo and erase, and scissored to each stroke's bounds. The active stroke and its predicted tail are drawn on top every frame and never touch the layer.
- `camera.ts`: view math. `screen = R(angle) * scale * world + t`. Pinch solves the view from two world anchors and snaps rotation within 4 degrees of upright.
- Stroke points (`x, y, pressure, tiltX, tiltY, t`) are the source of truth. Stamps are derived and not persisted.
- `scripts/measure-latency.mjs`: drives pen strokes through CDP into a running web view and prints the latency meter's stats.

### Measured latency (phase 1, 2026-12-07)

`scripts/measure-latency.mjs` runs 8 strokes of 240 Hz pen events through CDP and measures from the event's timestamp to the GPU submit. That covers the web view's share of latency. It excludes digitizer and driver time before the event, and scanout after the submit.

| Target | Canvas | Median | p95 | Worst | Note |
|---|---|---|---|---|---|
| Windows 11, WebView2 158, Galaxy Book 5 Pro 360 (Arc 140V), empty page | desynchronized | 0.8 ms | 1.5 ms | 3.6 ms | |
| Same, 1,016 strokes on the page | desynchronized | 0.8 ms | 1.5 ms | 8.0 ms | committed strokes are cached in the layer |
| Android 16 emulator, WebView 133 | desynchronized | 41 ms | 141 ms | 547 ms | GPU-forwarded emulator; not representative |

The WebView adds about 1 ms. End-to-end pen latency on the Galaxy Book is therefore the digitizer plus Windows Ink (outside our control) plus 1 ms plus up to one 120 Hz scanout (8.3 ms), with prediction hiding part of it. Android tablet numbers need a physical S Pen device. A full layer rebuild at 1,016 dense strokes (1.5 M stamps) takes about 69 ms, which is why view moves resample the cached layer instead.

## Documents and tabs (phase 2)

`NoteDoc (Y.Doc) -> engine observer -> derived Stroke[] -> renderer`

- `note.ts`: the Yjs schema (see `FORMAT.md`), `toY`/`fromY`, and a `Y.UndoManager` per document. Only `LOCAL` transactions are undoable; `LOAD` marks file loads.
- `engine.ts` observes the shown page's stroke array. A plain append goes straight onto the cached layer; anything else (erase, undo, a future remote edit) rebuilds it. Derived stamps are cached per Y.Map in a WeakMap, so undo and redo don't re-stamp.
- `tabs.svelte.ts`: one engine, many documents. Switching a tab calls `engine.load(doc, view)` and keeps the old tab's view. Each tab autosaves 2 s after an edit: to its file, or to `<app data>/recovery/<tab id>.strata` while untitled.
- `io.ts` / `lib.rs`: documents cross IPC as raw bytes, `[u32 LE header length][header JSON][doc][files...]`. Rust does the zip work (`strata_format::read/write`) and file access, via `tauri-plugin-fs` so Android `content://` URIs work too.

### Opening files from the OS
| Platform | Path |
|---|---|
| Windows, Linux | file association in `tauri.conf.json`. The first launch reads argv (`startup_paths`). Later launches are caught by `tauri-plugin-single-instance`, which emits `open-paths` to the running window. |
| macOS | `RunEvent::Opened`. Paths are queued for `startup_paths` and emitted as `open-paths`. |
| Android | intent filters (VIEW for our MIME type and `*.strata`, SEND/SEND_MULTIPLE). `MainActivity` queues the URIs; the page drains them with `StrataIntent.take()` on start and on the `strata-intent` event. |

## Library and pages (phase 3)

`library_scan -> LibraryStore -> Library.svelte`, and `NoteDoc.pages + setup -> InkEngine.pages (layout) -> Renderer`

- `library.rs`: the notes folder as the library. `scan` walks it (hidden entries skipped), reading only each note's manifest (`strata_format::read_manifest`), and purges bin items older than 30 days. Every command checks that its paths are inside the notes folder. Renames and moves return old/new path pairs, so `Tabs.retarget` moves open tabs along.
- `paper.ts`: `Setup` (paper kind, size, orientation, colour, default template) and `layout`, which stacks page rectangles top to bottom. Infinite canvas and endless scroll are one page.
- `engine.ts` keeps a `PageView` per page (stored map, derived strokes, rectangle, template), rebuilt from the doc on any change; derived strokes are cached per Y.Map, so this is cheap. Pen-down picks the page under the pen and records points relative to it. Only visible pages are drawn and hit-tested.
- `renderer.ts`: each layer rebuild draws the visible pages' backgrounds with one shader (paper colour plus template ruling, computed per pixel so it is sharp at any zoom), then the strokes, each offset by its page origin and clipped to its page.
- `thumbs.ts`: a Canvas 2D page drawer for thumbnails (saved to `thumbs/`, shown in the library and page manager) and template previews.

## Brush engine (phase 4)

`points -> StampEmitter(def) -> stamps or capsule nodes -> Renderer (RGBA coverage) -> layer`

- `brush/def.ts`: `BrushDef`, `normalize` (fills and clamps any input) and `brushHash` (synchronous, so a stroke can name its brush during pointer handling).
- `brush/emitter.ts`: stabilizer (streamline, lag), spacing, dynamics, seeded jitter and scatter, taper. `isRibbon` picks capsule mode for hard, round, unjittered brushes. `brush/dynamics.ts` maps pressure, tilt or velocity through a monotone curve; `brush/rng.ts` is mulberry32 seeded from the stroke id.
- `ink/renderer.ts`: tip and grain textures by sha-256 name, from the asset registry (`brush/assets.ts`: memory, then the device library). Coverage goes into an RGBA scratch target with `MAX` (or OVER for buildup), then composites in the stroke colour. Textures are scaled down to the quality option's limit on upload.
- `brush/erase.ts`: `cutStroke` clips a stroke's points against the eraser's capsule path. Partial erase replaces each hit stroke with its surviving runs in one transaction (one undo step).
- `doc/note.ts`: `useBrush` stores a snapshot under its hash at stroke commit; `brushOf` resolves a key (legacy id, snapshot, or legacy pen). `noteAssets` lists the images a saved note must carry.
- `brush/library.svelte.ts` + `brushlib.rs`: the device library (sets, active brush, six quick slots), saved 500 ms after a change. `brush/pack.ts` + `strata_format::pack`: `.strata-brushes` import and export, with entry, size and hash checks in Rust.
- UI: the rail shows the quick slots; tapping the active one opens `BrushPicker`. `BrushEditor` edits a brush with a live `ScratchPad` (its own small `InkEngine`). Sliders use the `precise` action.

## Gestures, shapes, selection, layers (phase 5)

- `ink/gestures.ts`: `TouchTracker`, a pure state machine fed touch points with their contact size. Two fingers landing within 150 ms and lifting within 250 ms without moving 10 px is undo; three is redo. Two fingers held still for 500 ms start the undo scrub (one step per 32 px sideways). One finger held 450 ms is `hold` (the tool wheel). A contact wider than 40 px is a palm and cancels taps. A tap restores the view to where the gesture began, so a tiny accidental pinch leaves no trace. `camera.ts` snaps rotation within 4° of each right angle.
- `ink/shapes.ts`: fitters registered with `registerShape` (line, arc, circle and ellipse by Kåsa and PCA fits, polygons and rectangles from RDP corners; a polygon is refused when its sides bulge). `engine.ts` watches for the pen holding still (`holdDetector`), snaps the live stroke to the best fit, and keeps a `ShapeSpec` on the stroke so `ShapeHandles` can edit it later (an option, on by default).
- `ink/select.ts`: affine maths, `lassoPick` (a stroke is picked when most of its points are inside), the selection box and its handles. While a selection is dragged, the renderer draws the picked strokes once into a `sel` target and blits it under the drag transform each frame; pen-up rewrites the points in one `NoteDoc.group` step, moving them to another page if the box centre crosses onto one. `SelectionOverlay` draws the lasso, box, handles and action bar.
- `doc/layers.ts` and the `NoteDoc` layer methods: per-page layers (hidden, locked, opacity, order). `Renderer.rebuild` takes layer groups; a translucent layer renders into a `group` target and composites once at its opacity. `LayersPanel` edits them.
- `lib/commands.ts`: one keyboard command registry with remappable chords (saved as `strata.keys`), never firing inside text fields. `ShortcutsPanel` rebinds them.
- `lib/color.svelte.ts` and `ColorPicker`: HSL, RGB and hex maths, palettes (`registerPalette`), recents and user palettes (saved as `strata.colors`). The engine's `opacity` goes on new strokes.
- `ToolWheel` (geometry in `components/wheel.ts`): opened by finger hold, right-click, Tab, or a hovering pen's side button (`hoverPress`), or pinned in a corner.

### Measured (phase 5, 2026-12-08)

Native release build (WebView2, Chrome 158, 120 Hz display), `app/scripts/perf-lasso.mjs`: 1,000 fineliner strokes selected and dragged for 2 s. Frame median 8.3 ms, p95 8.4 ms (the display's own rate). The worst frame, 67 ms, is the first one, which draws the selection picture. Commit at pen-up (rewrite plus re-stamp, one undo step) took 25 ms. `app/scripts/check-phase5.mjs` passes with real CDP pen, mouse and touch input: drawing on the active layer, a lasso move undone bit for bit, right-click opening the wheel, and a two-finger tap undoing.

## PDFs and export (phase 6a)

- `pdf/pdfjs.ts` wraps pdf.js (worker, passwords). `pdf/import.ts` `pdfToNote` makes one page per PDF page, with `bg: {kind: "pdf", asset, index}` and the page's size and rotation; the PDF itself is an asset. A Strata PDF reopens from its `strata.yjs` attachment over the PDF with Strata's own annotations removed (`pdf/strip.ts`).
- `pdf/bg.ts`: page pictures are rendered by pdf.js at the current zoom and kept in an LRU cache with a byte cap (96 MB, or 256 MB at High quality). The renderer draws them under the ruling and ink; while zooming, the old picture is scaled until a sharp one is ready.
- Overlays over the canvas, each on the visible PDF pages only: `TextLayer` (pdf.js text for select, copy and highlight; highlights are `marks` in `doc/marks.ts`, drawn by the renderer with multiply blending), `FormLayer` (HTML inputs over form widgets; values in `page.fields`), `SignaturePad`.
- `doc/pagestyle.ts`: the page style menu's sources (`registerPageStyle`): templates, clean copies of a page, pages from a PDF, images.
- `export/`: `registry.ts` (`registerExporter`, used by the Export sheet), `builtins.ts` (the three PDF kinds, PNG, JPEG, SVG, `.strata`), `pdf.ts` (`buildPdf`: prepares pictures on the main thread, assembles with pdf-lib in a worker), `raster.ts` (`renderPage` with a hidden renderer), `outline.ts` (ribbon strokes as vector outlines), `svg.ts`, `layered.ts` (PSD with ag-psd, OpenRaster zips).
- `Tabs.savePdf` saves PDF tabs as Strata PDFs (redaction warning, password notice); `Tabs.exportTab` writes an exporter's files.

### Checked (phase 6a, 2026-12-08)

`app/scripts/check-phase6a.mjs` passes natively over CDP: a PDF opened through the OS "open-paths" event, drawn on with a pen, saved as a Strata PDF and reopened with the stroke editable; all three PDF kinds and OpenRaster exported through the native writers; the redacted copy has no text; the OpenRaster zip starts with a stored `mimetype`. GIMP 3.2 opens the PSD and OpenRaster files with layers, opacity and visibility intact.

## Objects (phase 6b)

- Page objects live in `pages[i].items` (format 5): text boxes, images (assets by sha-256, crop as fractions) and sticky notes. Each kind is an `ItemKind` in `items/kinds.ts` (builtins in `items/builtins.ts`); plugins add kinds with `registerItemKind`. A kind gives its box, hit test, paint, and optionally `svg` and `pdf` forms.
- Drawing order everywhere is the same: each layer's objects under that layer's ink, sticky notes above all. The renderer draws objects as textures through `ItemBackend`, so a WebGPU backend can replace WebGL2 later. `paintItem` (`items/paint.ts`) paints one object to a canvas for textures, raster export and thumbnails.
- Text editing is a textarea over the page (`TextEditor.svelte`) with `TextStyleBar.svelte` above the keyboard; committing measures lines with `layoutText` and writes one undo step.
- The lasso selects objects with ink: `itemEdits` turns the selection transform into object edits (text size scales; a folded sticky only moves). Crop is its own mode with edge handles.
- Export: raster and SVG draw objects in order; Universal PDF writes text as real text in a font subset (WOFF 1.0 files in `static/fonts/pdf/`), images as images, other kinds as pictures; Strata PDF writes each object as an annotation (`/NM strata:item:<id>`) with the same drawing as its appearance and attaches image assets.

### Checked (phase 6b, 2026-12-09)

- `scripts/check-phase6b.mjs` against `pnpm tauri dev`: insert, lasso move, ink to image, save and reopen, Strata PDF export and reopen (9/9).
- Android emulator `strata36` (debug APK): text box typed with the soft keyboard, style bar visible above it; image inserted through the system photo picker.

## Sync and revisions (phase 7)

- `crates/strata-sync`: `SyncProvider` (list/stat/get/put/mkdir/rename/delete, conditional PUT) with a WebDAV implementation on ureq; `plan()` turns what each file looks like locally, remotely and at the last sync into an action; `Engine` runs sweeps (all synced folders) and `check_open` (open notes only), merges notes with yrs (`merge.rs`), makes conflict copies, keeps an offline queue and the server trash. State (`sync-state.json`) holds each file's last etag and hash, the queue and the synced folders.
- `app/src-tauri/src/sync.rs`: one background thread owns the engine; commands `sync_*` and events `sync://status|remote|conflict|trashed|changed|folders` connect it to the UI with absolute paths. The password lives in the keychain through `crates/tauri-plugin-strata-secrets` (keyring on desktop, AndroidKeyStore AES-GCM on Android).
- An open note is never rewritten by sync: the engine sends the Yjs update the tab lacks (from the state vector the tab reported at its last open/save), `Tabs` applies it with origin `REMOTE` (off the undo stack) once the pen is up, and the tab's next save writes and uploads the merge with a revision marker for the other device.
- The web app has its own port in `app/src/lib/web/sync/` (v0.14, OneDrive only): `core.ts` and `engine.ts` follow `strata-sync`, `merge.ts` merges with Yjs, and `service.ts` answers the same `sync_*` commands and `sync://*` events, so the UI is shared through `syncCall` (`doc/io.ts`). One browser tab syncs at a time (Web Locks). `fake-graph.ts` stands in for OneDrive in tests. A change to the rules in `strata-sync` belongs in both.
- Revisions are the `snapshots/<ms>.ysnap` files (gc is off). `NoteDoc.atSnapshot` rebuilds one as a separate doc for the browser; `restoreFrom` replaces only the pages that differ, as one undo step.

### Checked (phase 7, 2026-12-10)

- `scripts/check-phase7.mjs` against `pnpm tauri dev` and the `dav_server` example: upload, remote ink appearing live in the open note and surviving Ctrl+Z, PDF conflict copy, revision browser (9/9).
- Android x86_64 debug APK builds with the Kotlin secrets plugin.

## In-app updates (phase 8)

- `app/src-tauri/src/updates/`: `pick.rs` (pure: channel filter, semver order, no downgrade, asset lookup, digest parsing), `github.rs` (release list over ureq), `mod.rs` (`update_check`, `Updates` state, `verify_file`), `desktop.rs` (Tauri updater with the picked `latest.json` as its endpoint; download, verify, install) and `android.rs` (APK download to the cache, SHA-256 check, install through `crates/tauri-plugin-strata-updater`). Progress goes out as `update://progress`.
- `app/src/lib/updates.svelte.ts`: `Updates` decides when (prefs `updates`, `due()`, hourly tick, Wi-Fi wait) and holds the state shown by `UpdatePill.svelte` (tab strip and library header, inside the chrome that hides while drawing) and `UpdateSettings.svelte`. The window close handler installs a ready desktop update after `tabs.closeAll()`.

### Checked (phase 8, 2026-12-10)

- `scripts/check-phase8.mjs` against `pnpm tauri dev` with a local release-list fixture and a dummy bundle signed with the real updater key: check finds 99.0.0 on both channels, the app's own schedule downloads it and the pill reads "Restart to update", a damaged signature is refused and leaves nothing to install (6/6).
- Android release APK builds; `aapt` shows `REQUEST_INSTALL_PACKAGES` and the install receiver merged from the plugin.
- Install test with real builds (a 0.7.99 test build made with `STRATA_UPDATE_API_BUILD` pointing at `check-phase8.mjs --serve`):
  - Windows: the installed 0.7.99 found, downloaded and verified the signed 0.8.0 NSIS installer; closing the window ran it, and Strata came back as 0.8.0 (which then found nothing newer on GitHub).
  - Android (`strata36`): on the emulator's metered network the download waited ("Waiting for Wi-Fi") until tapped; the APK passed its SHA-256 check; the first tap opened Install unknown apps, the next the system update dialog, and 0.8.0 installed. An APK signed with another key is refused by Android (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`).

## Live collaboration (phase 9)

- Peer to peer: everyone in a session keeps a full WebRTC data channel to everyone else (at most 16; the smaller peer id makes the offer). Notes, cursors and pictures never touch a server. Signaling only introduces peers: `server/worker` (Cloudflare Worker, one Durable Object per room, the default), `server/node` (self-hosted, Docker, optional coturn) and `lan_signal.rs` (the hosting app on port 8787, so a LAN works with no internet). All speak `server/shared/protocol.ts`.
- `app/src/lib/collab/` loads only through `load.ts` (a dynamic import, skipped when Settings > Collaboration is Off):
  - `keys.ts` share keys (ECDSA P-256, kept by the app and synced apart from notes: `strata-sync/src/keys.rs`), signed invites (`<body>.<sig>` in the URL fragment), member proofs, room ids.
  - `grants.ts` signed grants in the root array `collab:grants` (revoke, role, remove, client, reset) and `accessOf`. The trusted keys come from the app's key store (members) or the invite (guests), never from the doc.
  - `filter.ts` `checkUpdate`: a guest's update keeps only its own client ids, and every struct is placed (page, layer, item kind, owner) and checked against the guest's permissions. A refused guest reloads from a member instead of undoing.
  - `session.ts` one note's session: handshake, Yjs sync, awareness, grants, asset transfer in 16 KB chunks, work held while the pen is down. `wire.ts` the binary messages; `rtc.ts` the WebRTC transport (framed over 16 KB); `signal.ts` the signaling client.
  - `store.svelte.ts` `CollabStore` per tab (share links, invite codes, presence) and `Presence` (cursors and live strokes over awareness); `guest.svelte.ts` `GuestStore` for `/join` and `strata://join`; `tools.ts` which tools a guest sees.
- UI: `ShareSheet.svelte` (link, 8-character code, QR), `PresenceBar.svelte` (people and their permissions), `CollabCursors.svelte`. The main page is `$lib/Workspace.svelte`; `/join` renders it with a guest, and the app opens `strata://join` links (tauri-plugin-deep-link) as guest tabs. GitHub Pages serves the browser guest at `/strata/join` (`.github/workflows/pages.yml`).

### Checked (phase 9, 2026-12-10)

- `tests/collab.spec.ts` (Playwright, in-page member from `collab/fixture.ts`, enabled by `VITE_STRATA_FIXTURE=1`): an ink-only guest has no text or insert tools, its stroke and cursor reach the member, the member's new page reaches it, and a revoke ends it.
- `scripts/check-phase9.mjs` against `pnpm tauri dev`: the app shares an edit link without "others" over LAN signaling; a headless Chromium joins, ink travels both ways, and the guest's eraser can't remove the host's stroke (it is told, and the stroke comes back) (8/8). CDP mouse input doesn't reach the WebView2 canvas, so the host's stroke is made through the document.
- Android (`strata36`, debug x86_64 APK): `adb shell am start -d strata://join#…` opened a guest tab on a desktop-hosted LAN session; a stroke drawn on the emulator reached the desktop and the desktop's reached the emulator.
- `server/`: Node relay 15 tests, Worker 6 tests; a `wrangler dev` run relayed offers, codes and "left".

## Performance pass (phase 10a)

The renderer keeps one screen-sized layer and does less work per change:

- `ink/lod.ts`: level of detail. Committed strokes under 4 device px wide on screen draw every 2nd stamp, under 2 px every 4th, by widening the vertex stride; buildup brushes never thin. Only the engine's renderer sets `Renderer.lod`; exports build their own renderer at full detail. `Stroke.reach` (widest stamp radius) is derived with the stamps.
- `ink/slicer.ts`: full rebuilds over 150,000 stamps run as a list of draw ops in 6 ms slices (3 ms with the pen down) into a back target, swapped in when done; strokes committed meanwhile are queued onto it. A view change cancels the job; the settle timer starts a new one. A pen-down on a stale view still rebuilds at once.
- `ink/dirty.ts`: a stroke-only change (every Yjs event under a page's `strokes`) redraws only the world rectangle of the strokes that differ by identity, old and new bounds. `Renderer.redrawRect` holds every pass to that box with a scissor. `drawList(world)` lists only strokes touching the area.
- `ink/overview.ts`: a double-buffered picture (long side at most 1024 px, and no bigger than the screen) of the content within 5 x 5 screens of the settled view, drawn in idle 4 ms slices with LOD forced. While the layer is stale it is drawn under the layer, whose outside is then transparent. Setting: "Rough preview while moving" (Display), on by default.
- `ink/pagecache.ts`: derived strokes live per page in an LRU cache with a 64 MB stamp budget; pages within one screen of the view are pinned. `sync()` derives pages on screen at once and other near pages in idle slices; `pageUnder()` loads the page the pen, eraser or lasso touches first. Evicted pages free their GL buffers (`Renderer.forget`). The Yjs doc stays whole.
- `BrushSample` reads its props through `$derived`, so the rail's samples no longer re-rasterise on every engine state update (that alone took most of each frame while panning).

### Measured (phase 10a, 2026-12-10)

`app/scripts/perf-10k.mjs` on a native release build, Galaxy Book, 120 Hz. Erase and undo are timed to the second animation frame after the change, so about 16.7 ms of each is waiting for frames.

| Case | Measure | v0.9.0 | v0.10.0 |
|---|---|---|---|
| A4 page, 10,000 strokes | pan p95 / zoom p95 | 19.3 / 19.7 ms | 8.4 / 8.4 ms |
| | full rebuild | 38.9 ms | 24.0 ms |
| | erase / undo to frame | 65.2 / 58.3 ms | 23.1 / 27.3 ms |
| Infinite canvas, 10,000 strokes | pan p95 / zoom p95 | 19.6 / 19.7 ms | 8.4 / 8.4 ms |
| Same, zoomed out 20x | zoom p95 / full rebuild | 19.2 / 38.8 ms | 8.4 / 18.8 ms |
| 120 pages x 300 strokes | pan p95 / zoom p95 | 19.8 / 19.7 ms | 16.6 / 16.6 ms |
| | erase / undo to frame | 354.1 / 90.4 ms | 8.5 / 12.2 ms |
| | stamp memory | 211 MB | 8.8 MB |
| | open | 2,806 ms | 751 ms |

v0.10.1 (dark theme, flipped pages), same build run in both themes on the same day: A4 page pan / zoom p95 16.6 / 8.4 ms dark vs 16.7 / 16.7 ms light; infinite canvas 16.7 / 8.5 dark vs 16.7 / 16.7 light; zoomed out 8.5 / 8.4 dark vs 16.7 / 8.4 light; 120 pages 16.7 / 16.7 dark vs 16.6 / 16.6 light; open 734 ms. Flipping costs nothing measurable; that day's light run was slower than v0.10.0's, so the 16.7 ms pans are the machine's state, not the change. Re-measure on a cool, plugged-in machine before reading these against v0.10.0.

Known hitches: saving a big note blocks a frame (see "Large notes" below), and zooming far out on a long note can stall one frame (about 0.2 s) while newly visible pages derive.

### Checked (phase 10a, 2026-12-10)

`check-phase5` (6/6), `check-phase6a` (15/15), `check-phase6b` (9/9), `check-phase7` (9/9) and `check-phase9` (8/8) pass on a dev build with these changes.

### Large notes (v0.14, 2026-12-25)

60 pages of 330 strokes, 25 MB (`scripts/perf-save.mjs`, desktop release build): a save after one stroke takes 1.1 to 1.9 s depending on what else the machine is doing, nearly all of it off the page's thread, with one stall of 0.15 to 0.2 s; opening takes about 0.5 s.

- `calm()` in `doc/tabs.svelte.ts` holds the heavy steps of a save (encoding, handing over the bytes) until the pen lifts, 5 s at most, so the stall doesn't land in a stroke.
- Thumbnails are redrawn only for pages that changed, found by a per-page change count (`doc/thumbs.ts`). Before, moved or recoloured ink kept its old thumbnail.
- Neither makes a save faster: old and new code alternated in one browser took 639 and 644 ms (median of 10), with 0.33 s stalls in both. The stall is Yjs encoding the whole note at once; doing better means saving only what changed, or encoding in a worker that holds its own copy.

## Renderer backends (phase 10c)

`ink/renderer.ts` keeps every drawing decision (layer cache, progressive rebuilds, dirty rectangles, overview, selection picture, level of detail) and draws through `Gpu` (`ink/gpu/types.ts`): targets, textures, instance buffers, `clear`, `draw`, `flush`. Two backends:

- `ink/gpu/webgl2.ts` (`WebGl2Gpu`): the previous GL code. Shaders in `ink/gpu/glsl.ts`.
- `ink/gpu/webgpu.ts` (`WebGpuGpu`): WGSL in `ink/gpu/wgsl.ts`. Draws record into one command encoder; `flush` (end of `present`) submits. Uniforms go to a ring of 256-byte slots with dynamic offsets, because `queue.writeBuffer` lands before the whole submission. Stamps are read from a storage buffer (the LOD stride varies per draw, and a vertex layout's stride is fixed per pipeline). Freed resources are destroyed after the next submit. Mipmaps are made by a downsample pass. Pipelines are cached by pipeline, blend and format; redundant pipeline, viewport and bind-group calls within a pass are skipped.
- `ink/gpu/layout.ts`: one uniform layout per pipeline, the single source of field order. GLSL std140 blocks and WGSL structs place f32, vec2/3/4 and mat3 the same way, so one packed `Float32Array` feeds either backend.
- Each stroke draws coverage into scratch, then composites. `drawRun` batches consecutive strokes whose device boxes don't overlap: one fast clear of scratch, all coverage passes, then all composites (2 render passes per run of up to 32 instead of 2 per stroke).
- `ink/gpu/pick.ts`: `prepareGpu(pref)` runs in the root layout's `load`, before the first canvas. Automatic: WebGL2 if it has a desynchronized canvas (latency gate); else WebGPU on a real adapter whose test scene (`ink/gpu/scene.ts`) matches WebGL2 on 98% of pixels within 3/255, the verdict kept in localStorage `strata.gpu` per adapter and app version. One `GPUDevice` serves every canvas. `gpuFor(canvas)` makes the backend.
- A canvas keeps its first context type, so a setting change or an unrecoverable device loss gives the engine a fresh canvas (`InkEngine.setCanvas`; Workspace re-keys the `<canvas>`). A lost device is first replaced once in place (`onLost(true)` rebuilds resources like a GL context restore).
- Exports (`export/raster.ts`) always use WebGL2.
- Scripts: `window.__strataGpu` (`status`, `compare(w, h)`); `Gpu.finish()` waits for the GPU (perf timing).

### Measured (phase 10c, 2026-12-10)

`perf-10k.mjs` and `measure-latency.mjs`, release build, Galaxy Book (Intel Xe2), 120 Hz, same session per backend.

| Case | Measure | WebGL2 | WebGPU |
|---|---|---|---|
| A4 page, 10,000 strokes | draw / pan / zoom p95 | 25.0 / 8.4 / 8.4 ms | 8.4 / 8.5 / 8.5 ms |
| | full rebuild | 19.9 ms | 54.6 ms |
| | erase / undo to frame | 28.0 / 29.2 ms | 57.2 / 47.5 ms |
| Infinite canvas zoomed out 20x | full rebuild | 17.2 ms | 41.7 ms |
| 120 pages x 300 strokes | pan / zoom p95 | 16.6 / 16.7 ms | 16.6 / 16.6 ms |
| | open | 785 ms | 781 ms |
| Pen input, 10,000 strokes | event to submit p50 / p95 | 0.8 / 1.7 ms | 7.6 / 8.2 ms |

Before batching, a WebGPU rebuild of the A4 page took 165 ms (two render passes per stroke). WebGPU pays per API call; WebGL2's desynchronized canvas draws live ink straight from the input event, while WebGPU waits for the next animation frame.

### Checked (phase 10c, 2026-12-10)

`app/scripts/check-phase10c.mjs` (native, WebView2): Automatic decides and says why; the test scene matches across backends; a pen stroke draws under WebGPU; live switching keeps one canvas and the note; a lost device recovers; a device that can't come back falls back to WebGL2 with the stroke kept. In the browser preview the WebGL2 refactor was pixel-identical to the old renderer (1/255 under rotation) for rebuild, dirty rectangle, selection drag, overview, progressive rebuild and LOD, and WebGPU matched WebGL2 on 99.1 to 99.8% of pixels within 3/255 (only procedural grain differs). Not checked: Android (no WebGPU expected; the fallback is unit-tested).

## Plugins (v0.13, panels, tools and pictures in v0.14)
`app/src/lib/plugins/`; the author's guide and package format are in [PLUGINS.md](PLUGINS.md).
- `manifest.ts` reads a `.strata-plugin` zip and copies the known fields out of `plugin.json`, refusing anything out of range. `examples.ts` bundles `app/plugins/*` as source.
- `sandbox.ts` runs one function: a hidden sandboxed frame, a worker in it, one message each way, then the frame is removed.
- `note.ts` turns pages into plain data and applies a command's answer (`applyEdits`) or builds an importer's note (`noteFrom`). Pages and strokes are found again by id, since the note may have changed meanwhile.
- `store.svelte.ts` keeps installed plugins in IndexedDB and registers each one's entries while it is on; the registries' `register*` functions return their unregister. `run.ts` runs a command on the open note and waits for pen-up before applying.
- A command with `fields` or `tool` opens `components/PluginPanel.svelte`. A tool runs after each finished stroke (`onInk` in `ink/engine.ts`). The plugin supplies data only; Strata draws the panel (`OptionFields.svelte`, shared with export).
