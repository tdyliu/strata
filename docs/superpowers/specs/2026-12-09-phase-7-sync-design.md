# Phase 7: WebDAV sync, notes folder move, revision browser

Status: approved in conversation 2026-12-09 (owner). Target tag v0.7.0.

## Intent

The owner runs a homelab Nextcloud and wants notes on every device without a third party. Notes edited on two devices must merge cleanly (Yjs), never produce "conflicted copy" files, and ink from another device should appear in an open note while working. The revision browser makes the history Strata already stores (`doc.yjs` with gc off, `snapshots/*.ysnap`) usable: scrub, restore, or branch a copy.

## Goals

1. `SyncProvider` trait in `crates/strata-sync`, one provider: **WebDAV / Nextcloud** (URL, user, app password).
2. Background sync with an offline queue; near-live merge into open notes (5-10 s).
3. Yjs merge for `.strata` notes; conflict copies for PDFs and other files.
4. Per-folder sync toggle; status badges in the library.
5. Credentials in the OS keychain (Windows Credential Manager, Android Keystore).
6. Move the default notes folder out of the OneDrive-redirected Documents.
7. Revision history browser: timeline slider, read-only preview, Restore, Save as copy.

## Non-goals

- OneDrive and Google Drive providers. Deferred to after phase 10, behind the same trait (owner, 2026-12-09).
- Instant real-time co-editing (phase 9 relay).
- Delta uploads (approach 3 below); revisit only if whole-file uploads hurt.
- History compaction (phase 10).

## Anti-goals

- A sync that ever silently loses ink, or overwrites another device's write (every upload is conditional).
- Remote ink arriving mid-stroke, or landing on the local undo stack.
- Sync making the app slow on weak hardware: closed notes must sync without loading into the webview.
- A Nextcloud folder that is no longer plain, browsable `.strata` / `.pdf` files.

## Approaches

1. **Rust sync engine, merge with `yrs`.** Rust polls ETags, downloads, merges `doc.yjs` with `yrs`, writes the zip, uploads with `If-Match`. Open notes receive the missing update through an event. **Chosen** (owner): closed notes sync cheaply; matches spec "cloud sync in Rust"; server stays plain files. Cost: Yjs/yrs update-format compatibility must be proven by fixtures; whole-file uploads.
2. Rust transports, webview Yjs merges. Rejected: every changed closed note must load into the webview, slow on weak devices and unreliable in Android background.
3. Per-device update files on the server, compacted later. Rejected: server no longer plain files, most work, phase 9 covers the live case better.

## Decided behaviour

### Notes folder move (Windows)
- Default notes folder becomes `%USERPROFILE%\Strata` (not OneDrive-redirected). `default_notes_dir` in `app/src-tauri/src/lib.rs` is the single place it is decided.
- First launch after update: move the existing `Documents\Strata` tree (including `.strata-folder.json` files and the library bin) to the new place, leave a `MOVED-TO.txt` in the old folder naming the new path, and remap the paths of open/recent tabs. If the target already exists and is non-empty, don't merge: keep the old location and tell the user.
- A setting to pick another notes folder (moved into the phase 10 settings panel later).
- Android unchanged (app storage).

### Sync
- **Live polling.** WebDAV has no push. Open notes: ETag check every ~5 s. Closed notes in synced folders: one PROPFIND sweep ~every 60 s and on app focus. Remote ink typically appears in 5-10 s.
- **Uploads** after ~2 s pen idle (and on save), conditional on the last known ETag (`If-Match`, or `If-None-Match: *` for new files). On 412: download, merge, retry.
- **Open notes.** The tab owns the local file (existing rule). Rust does not rewrite an open note's file; it emits the remote Yjs update to the webview. The editor applies it after pen-up, as a non-local transaction (excluded from `Y.UndoManager`), and the next save writes the merged file, which Rust then uploads.
- **Closed notes.** Rust merges local + remote `doc.yjs` with `yrs`, unions `assets/` and `snapshots/`, keeps the newer `thumbs/`, rewrites `manifest.json`, writes locally, uploads.
- **Note identity (builder's call).** The manifest gains a `docId` (random, set at creation, reset by "Save as copy" and "Save as"). Two copies of a note merge only when their `docId`s match. A same-named note with a different or missing `docId` is a conflict copy, never a merge, so two unrelated notes can't fuse. Old files get a `docId` on their next save; if an id-less local file and its remote copy are byte-identical, the first sync adopts one id.
- **First enable** of a folder with content on both sides: union by path, applying the rules above.
- **What syncs (builder's call):** every file in a synced folder except temp/partial files and recovery data. The brush library and app settings don't sync in phase 7, because each note already carries the brushes it uses.
- **Device label (builder's call):** the machine's hostname by default, editable in sync settings. It's used for conflict names and revision ticks.
- **Merge revision marker.** Each merge that brings in another device's changes adds a snapshot, so the timeline can go back to just before the other device's ink.
- **Offline queue.** Pending uploads and deletes persist across restarts; the queue drains when the server is reachable.
- **PDFs and other files.** Not merged. Both changed: the local one is renamed `name (conflict <device> <date>).pdf` and uploaded; the remote one is taken as `name.pdf`.
- **Deletes.** A delete moves the file to `.strata-trash/` on the server (purged after 30 days) and the local library bin. An edit wins over a delete: the edited note comes back.
- **Renames/moves** sync as delete + add. History travels inside the file.
- **Folders.** Sync is off by default per folder; the library root has its own toggle for loose notes. `.strata-folder.json` syncs with its folder (last writer wins; it is small library metadata).
- **Status badges** on folders and notes: synced, syncing, offline/queued, error. Setup UI: server URL, user, app password, a "Test connection" button, remote base path (default `/Strata`).
- **Credentials** in the OS keychain only, never in a file or the repo.

### Revision browser
- Opened from the note menu ("Revision history…") and Ctrl+H on desktop.
- The canvas shows a read-only preview; a bottom bar holds the timeline (one tick per snapshot), the date/time and the device label of the selected tick, and Restore / Save as copy / Close.
- Ticks come from `snapshots/*.ysnap`. The manifest gains an optional `revisions` list (`{ms, device}`); old files without it still load (device shown as unknown). Format docs and migration updated.
- Scrubbing rebuilds the past state with `Y.createDocFromSnapshot`, debounced ~150 ms.
- **Restore** makes the current doc equal to the old state in one undoable step (re-adds removed items as copies, deletes newer ones). History is kept; with sync on, it syncs like any edit.
- **Save as copy** writes `Name (8 Dec 14-32).strata` beside the original with fresh history.
- Disabled for notes opened as PDFs (no Yjs history).

## Constraints

- Low-end hardware and the S Pen latency path: polling and merges stay off the main thread and never block input.
- Registry principle (DECISIONS): providers register in a provider registry a plugin could use.
- Existing format rules: no entry names outside `assets/`, `thumbs/`, `snapshots/`; gc stays off.
- Tests: TDD for the sync engine (state machine, queue, conflict rules) and the yrs/Yjs round-trip (fixtures generated by the JS side, merged in Rust, read back in JS). WebDAV tested against an in-process mock server; one manual run against the owner's Nextcloud.

## Left to the builder

- WebDAV client crate vs hand-written `reqwest` requests (PROPFIND, GET, PUT, MOVE, DELETE, MKCOL).
- Keychain crates (e.g. `keyring` on Windows; an Android Keystore route via a Tauri plugin or JNI).
- Sync state storage (per-file ETag, last-synced state vector) location and format.
- How the background loop is scheduled on Android when the app is backgrounded (best effort; sync on resume is the floor).
- Exact badge icons, following `docs/DESIGN.md` tokens (load frontend-design before UI work).
