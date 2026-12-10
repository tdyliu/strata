# Strata

Pen-first notes and sketching for Windows, Linux, macOS and Android. It combines Concepts-style vector ink, Samsung Notes-style organization and a CSP/Procreate-style brush builder, all from one codebase.

Status: **v0.6.0** (phase 6a of 10). See [CHANGELOG.md](CHANGELOG.md) for details.

## What it does
- **Ink:** low-latency pen input with pressure and tilt, smoothing, an eraser that cuts strokes, and an infinite canvas or paged paper with templates.
- **Brushes:** 15 built-in brushes and a brush editor (tips, grain, dynamics, stabilizer, taper). Notes keep a copy of every brush they use, so ink never changes when you edit a brush. Brushes can be shared as `.strata-brushes` packs.
- **Editing:** layers, a lasso to move, scale, rotate and recolour ink, shapes that snap when you hold still, touch gestures, a tool wheel, and remappable shortcuts.
- **Library:** tabs, notes in folders under Documents/Strata, tags, a page manager, autosave, and crash recovery. Each folder can have its own default template.
- **Objects:** text boxes (Strata Sans, Serif and Mono), images you can crop, sticky notes that fold, and turning ink into an image; the lasso moves and edits them like ink.
- **PDFs:** open and write on PDFs, select and highlight text, fill in forms, add signatures and redaction marks, and add pages to finish worksheets. PDFs save in place as Strata PDFs: they look right in any viewer, and the ink stays editable when Strata reopens them.
- **Export:** Strata PDF, Universal PDF (everything flattened into the page), Flatten & redact (every page a picture), PNG, JPEG, SVG, PSD and OpenRaster with layers, and `.strata`.

## Stack
- **Tauri 2**: a Rust core plus desktop and Android shells.
- **Svelte 5 + SvelteKit (SPA mode) + Vite** for UI chrome. Why Svelte over Solid: it compiles away, and runes give Solid-like fine-grained reactivity. It is also Tauri's first-party template. The canvas is imperative WebGL2, so framework speed only matters for toolbars and panels.
- **WebGL2** custom brush engine, **Yjs** document model, **pdf.js / pdf-lib** for PDFs.
- Native notes use the `.strata` extension (zip container, see [docs/FORMAT.md](docs/FORMAT.md)).

## Layout
```
app/            Tauri app (SvelteKit frontend + src-tauri Rust shell, gen/android project)
crates/         strata-format (file container), strata-sync (sync providers)
server/         optional self-hosted collaboration relay (phase 9)
docs/           ARCHITECTURE, DECISIONS, FORMAT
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

## Release
Push a `v*` tag. CI builds Windows (MSI/NSIS), Linux (AppImage/deb/rpm), macOS (universal dmg) and Android (signed APK + AAB). It then publishes a GitHub Release with the Tauri updater manifest `latest.json`. Tags containing `-` (e.g. `v0.3.0-beta.1`) are published as prereleases.

Required repo secrets: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (may be empty/unset), `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`.

## License
GPL-3.0-only.
