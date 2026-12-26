# Web app (iPad and iPhone)

Status: phases 1 (2026-12-12), 2 (2026-12-23) and 3 (2026-12-25) built. Sharing and sync are not yet tried on a real iPad, nor sync against the real OneDrive; it stays off until the Microsoft registration accepts the web app ([how](CLOUD-SYNC.md)). Code: `app/src/lib/web/` (zip, `.strata`, file system, library), `io.ts` (`web`, `canSave`), `src/service-worker.ts`, `static/manifest.webmanifest`. Tests: `web/*.test.ts`, `tests/web-app.spec.ts`, `tests/web-sync.spec.ts`, and `strata-format/tests/web_written.rs` (the native side reads a file the web app wrote).

## Goal

Strata on an iPad or iPhone without the App Store: open https://tdyliu.github.io/strata/ in Safari, choose
Share > Add to Home Screen, and it runs full screen, offline, keeping notes on the device. The same build
works in any modern desktop browser.

Not a goal: matching the native apps feature for feature. Where the browser can't do something, the web app
says so plainly and offers the nearest thing (usually import or export).

## Why a web app and not a native iOS build

Tauri can build for iOS, but it needs a Mac, and installing outside the App Store needs either a paid Apple
developer account ($99 a year) or a free one whose installs stop working after 7 days. A Home Screen web app
needs neither, updates itself, and reuses almost all of the existing Svelte code: the canvas, brushes, Yjs
document, collaboration and settings already run in a browser today (the Pages build opens and draws; it
just can't save).

## What exists today

- `pages.yml` publishes the Svelte build to GitHub Pages. HTTPS, which service workers and private storage need.
- `io.native` (`app/src/lib/doc/io.ts`) is false in a browser, and every feature behind it is switched off.
- Everything behind `invoke(...)` is Rust: the `.strata` container (`strata-format`), the library on disk,
  recovery files, brush library storage, sync (`strata-sync`, which uses blocking HTTP and the file system),
  share keys, sign-in, updates, the LAN signaling relay.

## Design

### 1. One storage interface, two implementations

`io.ts` gets a `Backend` interface covering what the UI calls today (open, save, library scan, move, rename,
trash, recovery, brush library, share keys). The native backend is the current `invoke` calls, unchanged. The
web backend:

| Native (Rust) | Web |
|---|---|
| Notes folder on disk | Origin Private File System (OPFS): same folder tree, same `.strata` files |
| Library scan | Walk the OPFS tree; titles and colours cached in IndexedDB |
| `strata-format` zip read and write | TypeScript reader and writer for the same container, using the browser's own `CompressionStream("deflate-raw")`; tests read files written by the Rust side and the other way round |
| Recovery files | A recovery copy in OPFS, written on the same timer |
| Brush library | OPFS |
| `share-keys.json` | IndexedDB |
| OS file dialogs | `<input type=file>` to import; Share sheet (`navigator.share` with files) or download to export |

`io.native` checks become capability checks (`io.can.sync`, `io.can.lanHost`, ...) so each missing feature is
hidden or explained, not silently broken.

On first save the app calls `navigator.storage.persist()`, so the browser doesn't clear notes to free space.

### 2. Installable and offline

- `manifest.webmanifest` (name, icons from the new three-strokes icon, `display: standalone`, theme colours)
  and the Apple tags Safari still reads for Home Screen apps.
- A SvelteKit service worker caches the whole build, so it opens with no connection. A new version installs in
  the background; the app offers "Reload to update" instead of switching under the pen.

### 3. Pen and touch on iPad

Pointer events already carry Apple Pencil pressure and tilt, and hover on iPads that support it. Work needed:

- `touch-action: none` and blocking Safari's `gesturestart`, so pinches zoom the page, not the whole app.
- The tool wheel can't open from a pen button (see compromises), so on iPad the pinned wheel or a finger hold
  opens it, both of which already exist.
- Recover from a lost WebGL or WebGPU context when the app comes back from the background (Safari drops them).

### 4. Live collaboration

Already browser code (WebRTC and the internet signaling server). The web app can join and host through the
internet signaling server. Its share keys live in IndexedDB.

### 5. OneDrive sync

Built in `web/sync/`, as a TypeScript port of `strata-sync` rather than the WebAssembly core first planned here
(why: `DECISIONS.md`, 2026-12-25). `core.ts` is `plan.rs` and `state.rs`, `merge.ts` is `merge.rs` with Yjs,
`engine.ts` is `engine.rs`, `onedrive.ts` is the Graph and sign-in code, and `service.ts` stands in for
`src-tauri/src/sync.rs`: the same command names and events, so the rest of the app is shared. The same server
layout is used, so web and native devices sync with each other. Change the Rust and the TypeScript together.

- One window syncs at a time, held by a browser lock. A note open in another window waits until it closes.
- Sign-in leaves for Microsoft's page and returns; open notes are saved first.
- Tests run against a stand-in for OneDrive (`fake-graph.ts`).

The first plan, for the record:

Recommendation: split `strata-sync` into a pure core (`plan.rs`, `merge.rs` with `yrs`, key merging) compiled to
WebAssembly, and keep the network and storage parts per platform: Rust as now, TypeScript calling Microsoft
Graph with `fetch` on the web. Both platforms then decide conflicts and merges with the same code, which
matters more than anything else in sync. Requires a "single-page application" redirect URI added to the
existing Microsoft app registration (owner does this in the Azure portal).

## Compromises

What the web app can't do or does worse than the native apps, and why. Most come from iOS Safari, which is
the only engine allowed on iPhone and iPad.

**Files**
1. Notes live inside the web app's own private storage, not in the Files app or a folder you choose. Moving
   them out means Export; bringing them in means Import. Safari has no API for opening real folders.
2. Tapping a `.strata` file in Files, Mail or AirDrop can't open it in Strata. iOS doesn't let Home Screen web
   apps register as handlers for file types or receive shared files.
3. Removing the app from the Home Screen deletes its notes, and so does "Clear History and Website Data" in
   Settings. Nothing warns you first, which is why sync (or regular exports) matters more here.

**Sync**
4. Sync runs only while the app is open. iOS gives web apps no background time, so a note edited on the PC
   arrives when you open Strata on the iPad, not before.
5. You'll likely have to sign in to OneDrive again about once a day. Microsoft limits sign-ins made in a browser
   (with no server of its own) to 24 hours, and Safari blocks the hidden page that would renew them quietly.
   Avoiding this needs a small sign-in server, which Strata doesn't have.
6. The sign-in token sits in the browser's storage, not in the iPad's Keychain.

**Pen and drawing**
7. More lag behind the pen than the Tab S8 or the Galaxy Book. Safari has no low-latency canvas mode and no
   predicted pen positions. Expect roughly one extra frame.
8. Pencil double-tap and squeeze don't reach web pages, so erasing or opening the tool wheel from the pen
   itself isn't possible. Use the tool wheel or the toolbar instead.
9. iPadOS gestures from the screen edges (home, Control Centre, Quick Note from a corner) can't be turned off,
   so a stroke starting right at the edge can trigger them.
10. Very large notes may reload the app: Safari caps a page's memory well below a native app's.

**Collaboration**
11. The web app can't host on the same Wi-Fi without internet. That needs a local server, which browsers
    can't run. Hosting and joining through the internet work as usual.

**Updates**
12. Updates arrive by themselves the next time the app opens, with no release step. So a web app can be newer
    than your PC's version: the file format must keep opening older and newer files, as `FORMAT.md` versioning
    already requires.

## Phases

| Phase | What works after it | Rough size |
|---|---|---|
| 1 | Install, offline, notes saved on the device, import and export, pen tuned for iPad | 3 to 5 days |
| 2 | Live collaboration from the web app (built; `tests/web-share.spec.ts`) | Half a day (mostly testing on an iPad) |
| 3 | OneDrive sync (built; `tests/web-sync.spec.ts`) | A real sign-in still to try |

Testing needs a real iPad with an Apple Pencil for phases 1 and 3; Playwright's WebKit covers the rest.
