<p align="center"><img src="app/src-tauri/icons/128x128@2x.png" width="96" alt=""></p>

<h1 align="center">Strata</h1>

<p align="center">Pen-first notes and sketching for Windows, Android, macOS and Linux.<br>
Vector ink you can keep editing, brushes you build yourself, and notes that stay in step across your devices.</p>

<p align="center"><a href="https://github.com/tdyliu/strata/releases/latest"><b>Download v0.14.0</b></a> · <a href="CHANGELOG.md">What's new</a> · <a href="https://tdyliu.github.io/strata/">Try it in a browser</a></p>

![Strata with a sketch on a page and the tool wheel open](docs/screenshot.png)

## Install

Pick the file for your device from the [latest release](https://github.com/tdyliu/strata/releases/latest). After that, Strata offers updates itself.

| Device | File | First launch |
|---|---|---|
| Windows 10 or 11 | `Strata_x.y.z_x64-setup.exe` | Windows SmartScreen may warn: choose **More info**, then **Run anyway**. |
| Android 7 or later | `Strata_x.y.z_android.apk` | Allow your browser or file manager to install apps when Android asks. |
| macOS | `Strata_x.y.z_universal.dmg` | Drag to Applications, then right-click Strata and choose **Open** the first time. |
| Linux | `.AppImage`, `.deb` or `.rpm` | The AppImage runs anywhere once marked executable. |

The installers aren't code-signed yet, which is why Windows and macOS ask once.

**iPad and iPhone:** open [tdyliu.github.io/strata](https://tdyliu.github.io/strata/) in Safari, then Share, Add to Home Screen. It works offline and keeps notes on the device; OneDrive sync there isn't switched on yet. [What the web app can and can't do](docs/WEB-APP.md).

## What it does

**Writing and drawing**
- Low-latency pen with pressure and tilt, palm rejection, and finger pan and zoom.
- Infinite canvas or paged paper with templates and paper colours.
- 15 brushes and a brush editor (tip, grain, dynamics, stabilizer, taper). Sizes in millimetres, opacity in percent.
- Layers, a lasso that moves, scales, rotates and recolours, and shapes that snap when you hold still.
- A tool wheel for brushes, size, opacity and colour, opened from the pen's button, a right-click or a finger hold.

**On the page**
- Text boxes, images you can crop, sticky notes, and ink turned into an image.
- PDFs: write on them, highlight text, fill in forms, sign, redact, and add pages. They save as ordinary PDFs that keep the ink editable in Strata.

**Organizing**
- Tabs, folders, tags, search, a bin, a page manager, autosave and crash recovery.
- Import from Xournal++, Saber, Rnote, PDFs and pictures.
- Export to PDF, PNG, JPEG, SVG, and PSD or OpenRaster with layers.
- Plugins for more templates, palettes, commands, tools and file formats, run in a sandbox. [Write your own](docs/PLUGINS.md).

**Across devices**
- Sync whole folders or single notes through OneDrive or your own WebDAV server (Nextcloud and others). Ink from two devices merges instead of overwriting. See [cloud sync](docs/CLOUD-SYNC.md).
- A note open on two of your devices is live: strokes and cursors appear on the other as you draw.
- Share a note by link, code or QR code for live editing with others, in Strata or in a browser.

## Build from source

Needs Rust stable, Node 24, pnpm 12, and on Windows the MSVC Build Tools. Android also needs the Android SDK, NDK 30.0.16248370 and JDK 21 (Android Studio's `jbr` works).

```powershell
cd app; pnpm install
pnpm tauri dev                 # desktop
pnpm tauri android dev         # Android (needs ANDROID_HOME, NDK_HOME, JAVA_HOME)
pnpm test                      # unit tests
pnpm test:e2e                  # browser tests
cargo test --workspace         # Rust tests, from the repository root
```

OneDrive sign-in needs your own app registration: put its ID in `app/src-tauri/.env` as `STRATA_MICROSOFT_ID` ([how](docs/CLOUD-SYNC.md)). Without it, a build offers WebDAV only.

### How it's made
- **Tauri 2:** a Rust core with desktop and Android shells.
- **Svelte 5** for panels and toolbars; the canvas is its own WebGL2 brush engine, with WebGPU where it draws correctly.
- **Yjs** for the document, which is what lets ink from several devices merge.
- **pdf.js** and **pdf-lib** for PDFs.
- Notes are `.strata` files, a zip container described in [FORMAT.md](docs/FORMAT.md).

```
app/        the app: Svelte frontend, src-tauri Rust shell, generated Android project
crates/     strata-format (file container), strata-sync (sync engine and providers)
server/     signaling server for live editing, can be self-hosted
docs/       architecture, cloud sync, decisions, design, file format, web app plan
```

### Releasing
Push a `v*` tag. CI builds every platform and publishes a GitHub release with the updater manifest `latest.json`; tags containing `-` (such as `v0.12.0-beta.1`) become prereleases.

Repository secrets: `TAURI_SIGNING_PRIVATE_KEY` (and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if it has one), `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`. For cloud sign-in in released builds: `STRATA_MICROSOFT_ID`, and optionally `STRATA_GOOGLE_DESKTOP_ID`, `STRATA_GOOGLE_DESKTOP_SECRET`, `STRATA_GOOGLE_ANDROID_ID`.

## License

[GPL-3.0-only](LICENSE).
