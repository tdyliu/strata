# Phase 10a: performance pass (v0.10.0)

## Intent

The spec's phase 10 bar: 10,000+ strokes per page at 60 fps or better, with lazy page loading. The owner cares most about limited hardware, so every gain must come from doing less work, not from spending more memory or GPU.

Phase 10 is split. 10a (this doc) is the engine work. 10b (settings, dark theme, accessibility, onboarding, v0.10.1) is designed separately and kept visually minimal, because a full frontend redo comes last.

## Where it stands

- Committed ink lives in one screen-sized layer texture (`renderer.ts`). A pan or zoom resamples it (soft) until the view settles; then, and on every erase, undo or remote edit, `rebuild` redraws the whole thing.
- `engine.ts` skips pages off screen (`visible`) but draws every stroke of a visible page. `drawList` also filters strokes per layer on every rebuild.
- Measured: a full rebuild at 1,016 dense strokes (1.5 M stamps) takes about 69 ms on the Galaxy Book. At 10k strokes that is roughly 0.7 s, which is a visible stall on every erase and every settled zoom.
- `PageView`s, and their derived stamps, exist for every page of the note, whether near the view or not.

## Goals

1. Drawing, panning and zooming hold the display rate (60 fps or better) on a page with 10,000 strokes, and on an infinite canvas with 10,000 strokes spread over a wide area, on the Galaxy Book (native release build). The canvas is today's worst case: it is one unbounded page, so page culling never skips anything.
2. An erase or undo on that page costs a few milliseconds, not a full rebuild.
3. A long note (100+ pages) opens quickly and its memory tracks what is near the view, not the page count.
4. No visible quality loss at rest: once the view settles, the picture is exactly what a full rebuild draws today.

## Non-goals

- The WebGPU / WebGL2 / Auto renderer option. It moves to its own small phase after 10b, decided on 10a's numbers.
- Tile caches (approach B, below).
- Android latency measurement (still needs a physical S Pen device).

## Anti-goals

- More GPU memory than today's screen-sized targets, plus a small fixed budget. Weak tablets come first.
- Ink that looks different at rest, or a stroke that pops in late while the pen is down.
- Any change to the file format or to how old ink is stored.

## Approaches

- **A. Smaller, spread-out redraws (picked).** Cull strokes to the view, redraw only dirty rectangles, spread full redraws across frames, load pages lazily, plus level of detail. Keeps the current renderer and its memory profile.
- **B. Tile cache (rejected).** World-space tiles at several zoom levels make pans reuse cached pixels at any stroke count, but it rewrites the layer system and costs a lot of GPU memory: wrong for low-end tablets.
- Level of detail (owner's question) fits A: simplified strokes when they are tiny on screen, and a cheap fill of the margin around the view.

## Design

### 1. Stroke culling

- Each `PageView` keeps a spatial index of its strokes' page-local bounds (a uniform grid or flat sorted bins; builder's call, a dependency is not needed). Bounds come from the derived stamps, padded by the stamp radius.
- `drawList` takes the current visible world rectangle and returns only strokes that intersect it, already grouped by layer (one pass, not a filter per layer).
- The index is updated incrementally on append and erase, and rebuilt when a page's stroke array is replaced.

### 2. Dirty-rectangle redraws

- Erase, undo, redo, a remote edit, a lasso commit or a layer change marks a world-space dirty rectangle (union of the old and new bounds of the touched strokes and objects) instead of the whole layer.
- The renderer redraws just that rectangle: scissor to it, clear to the page/backdrop, redraw page background, the strokes and objects the index returns for it, in layer order. Translucent layers use the group target under the same scissor.
- Changes that affect everything (layer opacity or visibility, page style, template, a view change) still mark the whole layer.

### 3. Progressive full rebuilds

- A full rebuild draws in time-boxed slices (about 6 ms per frame, so the frame budget holds at 120 Hz), nearest-to-centre strokes first.
- Until it finishes, the screen shows the previous layer resampled under the new view, with finished slices drawn over it, so nothing flashes or goes blank. The rebuild draws into a second target and swaps when done; the old layer is the fallback.
- Pen input wins: if the pen goes down mid-rebuild, the live stroke draws on top as today and the rebuild keeps going in the remaining frame time. A stroke committed mid-rebuild goes on both targets.
- Below a small cost (for example under about 4 ms of estimated work), the rebuild stays synchronous, as today.

### 4. Level of detail

- **Tiny strokes:** when a stroke's on-screen width is below a few device pixels, it draws with a reduced stamp spacing step (or as a plain polyline at its mean colour and width). Owner-visible texture and grain cannot show at that size. The threshold is tuned so a zoomed-out page looks the same at a glance.
- **Margin:** while panning, the area just outside the view (about half a screen each side) is drawn in the reduced mode during progressive rebuilds, so a short pan shows ink immediately, then sharpens.
- At rest, after the progressive rebuild completes, everything on screen is full quality (goal 4).

### 4b. Overview picture (setting)

- A single low-resolution picture of the whole page set or canvas (about 1024 px on its long side, roughly 4 MB of GPU memory), refreshed in the background after edits, off the pen path.
- Drawn under the layer while the view moves, so any area not yet redrawn shows a blurry version of the real ink instead of blank paper, then sharpens. On a very large canvas it is coarse but still shows where ink is.
- GPU memory only; note files do not change. A setting placed with the other performance settings (Settings > Display, beside image quality and frame rate): "Rough preview while moving (uses about 4 MB of graphics memory)". On by default; turning it off frees the memory on weak devices.

### 5. Lazy pages

- A `PageView` has a light form (rect, template, stroke count) and a full form (derived stamps, spatial index). Full forms exist for pages within about one screen of the view, and are dropped (LRU, page count and stamp-byte budget) when far away.
- Pages become full as they approach the view, derived off the pen-input path (idle callbacks or small slices per frame), nearest first.
- The doc itself (Yjs) stays fully loaded: lazy here means derived data and GPU buffers, not the file. Per-stroke GPU buffers follow their page out.
- Page manager thumbnails keep their existing cache and do not force full forms.

### 6. Measurement

- A perf script (extend `app/scripts/perf-brushes.mjs` or add `perf-10k.mjs`) makes a 10,000-stroke page, a 10,000-stroke infinite canvas and a 120-page note in a scratch folder (not the real notes folder), then measures over CDP: frame times while drawing, panning and zooming, erase cost, full rebuild duration, open time and JS heap for the long note.
- Results and before/after numbers go into `docs/ARCHITECTURE.md`, as earlier phases did.

## Constraints

- Every change must keep `check-phase5`, `check-phase6b`, `check-phase7` and `check-phase9` passing (lasso, objects, sync merges, collab remote edits all trigger redraws).
- Tests: unit tests for the spatial index, dirty-rectangle math and the LOD threshold (TDD, like the brush math). The progressive scheduler gets a test with a fake clock.
- Selection drag keeps its own cached picture, unchanged.
- Exports draw at full quality, never through LOD or progressive paths.

## Left to the builder

- Index structure, slice budget, LOD threshold and margin size (measure, then record the values in DECISIONS.md).
- Whether dirty rectangles merge into one or stay a short list.
- Order of work; measuring first is recommended so each step shows its gain.
