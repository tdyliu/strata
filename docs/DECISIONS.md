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
