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
| Frontend shell | `app/src/routes/+page.svelte` | phase 1: canvas, tool rail, undo/redo, view chip, latency HUD (F3 or `?hud`) |
| Ink engine | `app/src/lib/ink/` | phase 1: see "Ink engine" below |
| Format | `crates/strata-format` | manifest type + version constants |
| Sync | `crates/strata-sync` | provider enum only |
| Collab relay | `server/` | not started (phase 9) |

## Build & release
- `Cargo.toml` at the root is a workspace containing the app crate and `crates/*`, with a shared release profile.
- The Android project is generated into `app/src-tauri/gen/android` and committed, so the manifest (intents) and signing can be customized. Release signing reads the gitignored `gen/android/keystore.properties`, which CI writes from secrets.
- The updater pubkey and endpoint live in `tauri.conf.json`. `tauri.release.conf.json` turns on `createUpdaterArtifacts` only in CI, so local builds don't need the private key.

## Ink engine (phase 1)

`pointer events -> OneEuro filter (screen px) -> world coords -> StampEmitter -> Renderer`

- `engine.ts`: the input pipeline. It handles coalesced and predicted pointer events, pen, touch and mouse routing, palm rejection, pinch, pan, zoom and rotate, the eraser and undo. On a desynchronized canvas it presents directly from `pointermove`.
- `filter.ts`: the One Euro filter. It smooths in screen space, so the feel doesn't depend on zoom.
- `brushes.ts`: brush definitions, the pressure curve and `StampEmitter`. The emitter places evenly spaced `[x, y, r, a]` stamps in world units and carries the leftover distance across input segments.
- `renderer.ts`: WebGL2. Each stroke is stamped into an R8 scratch target with `MAX` blending, so overlaps never darken. It is then composited once in the stroke colour, with normal or multiply blending. Committed strokes live in a screen-sized layer texture, rebuilt on view change, undo and erase, and scissored to each stroke's bounds. The active stroke and its predicted tail are drawn on top every frame and never touch the layer.
- `camera.ts`: view math. `screen = R(angle) * scale * world + t`. Pinch solves the view from two world anchors and snaps rotation within 4 degrees of upright.
- `history.ts`: ops are ordered insert and remove steps with indices, so undoing an erase restores z-order exactly.
- Stroke points (`x, y, pressure, tiltX, tiltY, t`) are the source of truth. Stamps are derived and not persisted (phase 2).
- `scripts/measure-latency.mjs`: drives pen strokes through CDP into a running web view and prints the latency meter's stats.

### Measured latency (phase 1, 2026-12-07)

`scripts/measure-latency.mjs` runs 8 strokes of 240 Hz pen events through CDP and measures from the event's timestamp to the GPU submit. That covers the web view's share of latency. It excludes digitizer and driver time before the event, and scanout after the submit.

| Target | Canvas | Median | p95 | Worst | Note |
|---|---|---|---|---|---|
| Windows 11, WebView2 158, Galaxy Book 5 Pro 360 (Arc 140V), empty page | desynchronized | 0.8 ms | 1.5 ms | 3.6 ms | |
| Same, 1,016 strokes on the page | desynchronized | 0.8 ms | 1.5 ms | 8.0 ms | committed strokes are cached in the layer |
| Android 16 emulator, WebView 133 | desynchronized | 41 ms | 141 ms | 547 ms | GPU-forwarded emulator; not representative |

The WebView adds about 1 ms. End-to-end pen latency on the Galaxy Book is therefore the digitizer plus Windows Ink (outside our control) plus 1 ms plus up to one 120 Hz scanout (8.3 ms), with prediction hiding part of it. Android tablet numbers need a physical S Pen device. A full layer rebuild at 1,016 dense strokes (1.5 M stamps) takes about 69 ms, which is why view moves resample the cached layer instead.
