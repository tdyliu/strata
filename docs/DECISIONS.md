# Decisions

Newest last. Each entry gives the date, the decision and the reason.

- **2026-12-07: The name is Strata, the extension `.strata`, MIME `application/vnd.strata.notes+zip`.** The extension comes from the app name, as the owner chose. It does not collide with any common format.
- **2026-12-07: The license is GPL-3.0-only and the repo is public.** Owner choice.
- **2026-12-07: The UI is Svelte 5 + SvelteKit SPA, not Solid.** Svelte is Tauri's first-party template and has a small compiled runtime. The hot path (the canvas) is imperative WebGL either way. See the README.
- **2026-12-07: Version scheme.** Phase 0 is `v0.0.1`. Phase N (N ≥ 1) is `v0.N.0`. Betas are `-beta.K` tags, which ship as GitHub prereleases.
- **2026-12-07: Updater artifacts are CI-only.** A separate `tauri.release.conf.json` sets `createUpdaterArtifacts`, so `pnpm tauri build` works locally without the signing key.
- **2026-12-07: The updater key has no password.** This keeps CI simple. The private key lives only in the repo secret and in the owner's offline backup. Rotating it means shipping a new pubkey in a release signed with the old key.
- **2026-12-07: The Android release keystore is self-generated (RSA 4096, alias `strata`).** It is for sideloading. A future Play listing would use Play App Signing with this as the upload key.
- **2026-12-07: Android builds don't use tauri-action.** Its `mobile` mode is still experimental, so the Android job calls `tauri android build` directly and uploads with `gh`.
- **2026-12-07: Samsung Cloud gets no sync provider.** There is no public third-party API. Samsung users are covered by OneDrive (Samsung Notes already syncs through it).
- **2026-12-07: Desktop installers are not code-signed yet.** Windows will show SmartScreen and macOS Gatekeeper warnings. Signing certificates can be added as CI secrets later.
- **2026-12-07: The brush engine stamps on WebGL2 with per-stroke MAX coverage.** Stamping (not tessellated ribbons) is what later phases need for textured, CSP-style brushes. MAX coverage in a scratch target stops translucent strokes from darkening where they overlap, and lets the marker multiply.
- **2026-12-07: The committed layer is one screen-sized texture, rebuilt on view change.** This is simple and correct. A large page will rebuild slowly during pinch; tiled caching is planned for phase 10 (target: 10k strokes at 60 fps).
- **2026-12-07: Smoothing is a One Euro filter in screen space (minCutoff 2 Hz, beta 0.03).** It steadies slow strokes and adds almost no lag on fast ones. Predicted events extend a throwaway copy of the stroke for display only.
- **2026-12-07: Brush size is in page units.** Zooming in makes strokes look bigger, as on paper. This matches Samsung Notes and Concepts.
- **2026-12-07: Palm rejection, phase 1 rule.** Once a pen has touched the canvas, fingers only navigate: one finger pans, two fingers pinch, zoom and rotate. A pen-down cancels any pan, pinch or stroke a palm started. Before any pen is seen, a single finger draws. Rejection by contact size, and a "finger draws" setting, come with gestures in phase 5.
- **2026-12-07: Erasing is per stroke.** It is triggered by the eraser tool, the pen's eraser end, or holding the barrel button. Pixel and partial erasing come with the full brush engine in phase 4.
- **2026-12-07: Navigation.** Wheel pans, Ctrl or ⌘ + wheel zooms (trackpad pinch arrives as Ctrl + wheel), Alt + wheel rotates, Space- or middle-drag pans, Ctrl + 0 resets the view.
- **2026-12-07: The pressure response is a normalised exponential, f(x) = (1 - e^(-kx)) / (1 - e^(-k)), with k set by the user in -4..4. The default is k = 2 (soft).** One knob covers firmer, linear and softer while pinning f(0) = 0 and f(1) = 1. At the default, half pressure gives 73% and 80% gives 92%, so the top of the range is easy to reach. Each stroke stores the k it was drawn with and keeps raw pressure, so changing the setting never alters existing ink. The setting is saved per device in localStorage; it moves to the settings store in phase 10.
