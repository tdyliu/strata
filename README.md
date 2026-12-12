# Strata

Pen-first notes and sketching for Windows, Linux, macOS and Android. It combines Concepts-style vector ink, Samsung Notes-style organization and a CSP/Procreate-style brush builder, all from one codebase.

Latest release: **v0.10.3**, on the [releases page](https://github.com/tdyliu/strata/releases). `main` is ahead of it; see [CHANGELOG.md](CHANGELOG.md).

## What it does
- **Ink:** low-latency pen input with pressure and tilt, smoothing, an eraser that cuts strokes, and an infinite canvas or paged paper with templates.
- **Brushes:** 15 built-in brushes and a brush editor (tips, grain, dynamics, stabilizer, taper). Notes keep a copy of every brush they use, so ink never changes when you edit a brush. Brushes can be shared as `.strata-brushes` packs.
- **Editing:** layers, a lasso to move, scale, rotate and recolour ink, shapes that snap when you hold still, touch gestures, a tool wheel, and remappable shortcuts.
- **Library:** tabs, notes in folders (Documents/Strata by default), tags, search, a bin, a page manager, autosave, and crash recovery. Each folder can have its own default template. Notes can share a title.
- **Objects:** text boxes (Strata Sans, Serif and Mono), images you can crop, sticky notes that fold, and turning ink into an image; the lasso moves and edits them like ink.
- **PDFs:** open and write on PDFs, select and highlight text, fill in forms, add signatures and redaction marks, and add pages to finish worksheets. PDFs save in place as Strata PDFs: they look right in any viewer, and the ink stays editable when Strata reopens them.
- **Sync:** keep whole folders or single notes in step between devices through OneDrive or your own WebDAV server (Nextcloud and others). Ink written on two devices at once is merged, not overwritten, and renames carry over. You sign in through your browser, and in OneDrive Strata can only open its own folder. Google Drive support is written but not offered yet. See [docs/CLOUD-SYNC.md](docs/CLOUD-SYNC.md).
- **Live collaboration:** share a note by link, code or QR code. Others join in Strata or in a browser, with permissions you choose.
- **Import:** PDFs, pictures, and notes from Xournal++, Saber and Rnote.
- **Looks:** light and dark themes, accent colours and paper colours.
- **Export:** Strata PDF, Universal PDF (everything flattened into the page), Flatten & redact (every page a picture), PNG, JPEG, SVG, PSD and OpenRaster with layers, and `.strata`.

## Stack
- **Tauri 2**: a Rust core plus desktop and Android shells.
- **Svelte 5 + SvelteKit (SPA mode) + Vite** for UI chrome. Why Svelte over Solid: it compiles away, and runes give Solid-like fine-grained reactivity. It is also Tauri's first-party template. The canvas is imperative WebGL2, so framework speed only matters for toolbars and panels.
- **WebGL2** custom brush engine (WebGPU optional), **Yjs** document model, **pdf.js / pdf-lib** for PDFs.
- Native notes use the `.strata` extension (zip container, see [docs/FORMAT.md](docs/FORMAT.md)).

## Layout
```
app/            Tauri app (SvelteKit frontend + src-tauri Rust shell, gen/android project)
crates/         strata-format (file container), strata-sync (sync engine, OneDrive, Google Drive, WebDAV)
server/         signaling server for live collaboration, can be self-hosted
docs/           ARCHITECTURE, CLOUD-SYNC, DECISIONS, DESIGN, FORMAT
```

## Develop
Needs Rust stable, Node 24, pnpm 12, and on Windows the MSVC Build Tools. For Android you also need the Android SDK, NDK 30.0.16248370 and a JDK 21 (Android Studio's `jbr` works).

```powershell
cd app; pnpm install
pnpm tauri dev                 # desktop
pnpm tauri android dev         # Android device/emulator (needs ANDROID_HOME, NDK_HOME, JAVA_HOME)
pnpm test                      # unit tests (Vitest)
pnpm test:e2e                  # Playwright smoke test
cargo test --workspace         # from repo root
```

Cloud sign-in needs your own app registration: put its ID in `app/src-tauri/.env` as `STRATA_MICROSOFT_ID` ([docs/CLOUD-SYNC.md](docs/CLOUD-SYNC.md)). A build without it offers WebDAV only.

## Release
Push a `v*` tag. CI builds Windows (MSI/NSIS), Linux (AppImage/deb/rpm), macOS (universal dmg) and Android (signed APK + AAB). It then publishes a GitHub Release with the Tauri updater manifest `latest.json`. Tags containing `-` (e.g. `v0.3.0-beta.1`) are published as prereleases.

Required repo secrets: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (may be empty/unset), `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`.

Optional, for cloud sign-in in released builds: `STRATA_MICROSOFT_ID`, `STRATA_GOOGLE_DESKTOP_ID`, `STRATA_GOOGLE_DESKTOP_SECRET`, `STRATA_GOOGLE_ANDROID_ID`.

## License
GPL-3.0-only.
