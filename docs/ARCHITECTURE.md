# Architecture

_Kept current each phase. Last updated: phase 0._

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
| App shell | `app/src-tauri/src/lib.rs` | phase 0: one IPC command, `format_info` |
| Frontend | `app/src/routes/+page.svelte` | phase 0: placeholder |
| Format | `crates/strata-format` | manifest type + version constants |
| Sync | `crates/strata-sync` | provider enum only |
| Collab relay | `server/` | not started (phase 9) |

## Build & release
- `Cargo.toml` at the root is a workspace containing the app crate and `crates/*`, with a shared release profile.
- The Android project is generated into `app/src-tauri/gen/android` and committed, so the manifest (intents) and signing can be customized. Release signing reads the gitignored `gen/android/keystore.properties`, which CI writes from secrets.
- The updater pubkey and endpoint live in `tauri.conf.json`. `tauri.release.conf.json` turns on `createUpdaterArtifacts` only in CI, so local builds don't need the private key.
