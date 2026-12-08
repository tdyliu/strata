# Changelog

## v0.2.0 — Phase 2 (2026-12-07)
- Notes save as `.strata` files: a zip with a manifest, the Yjs document and revision snapshots. The format is documented in `docs/FORMAT.md`.
- Tabs: several notes open at once, each with its own undo and view. Drag to reorder, middle-click or Ctrl+W to close, Ctrl+Tab to switch. A dot marks unsaved work.
- Ctrl+N, Ctrl+O, Ctrl+S and Ctrl+Shift+S, plus an Open menu with recent files.
- Autosave: saved notes write themselves 2 s after an edit. Untitled notes are kept in a recovery folder and come back after a crash.
- A save-status cloud next to the tabs shows Saved, Saving…, Unsaved changes, Not saved to a file yet, or Couldn't save. Its menu has the autosave switch and Save now.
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
