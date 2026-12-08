# Changelog

## Unreleased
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
