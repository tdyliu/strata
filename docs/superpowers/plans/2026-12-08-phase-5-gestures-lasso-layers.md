# Phase 5: Gestures, Tool Wheel, Lasso, Layers, Shape Snapping — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Concepts-style interaction on top of the phase 4 engine: touch gestures (tap undo/redo, undo scrub, 90° rotation snap, finger-draw setting, contact-size palm rejection), draw-and-hold shape snapping with handles, a lasso with move/scale/rotate/recolor/rebrush/duplicate, layers per page, a radial tool wheel, a dockable toolbar with an opacity slider and a full colour picker, and remappable shortcuts with a configurable pen button.

**Architecture:** Layers are metadata (`page.layers`: id, name, hidden, locked, opacity), and each stroke names its layer with a `layer` key. Strokes stay in the page's single `strokes` array, so moving ink between layers is a key change, and pre-v0.5 notes need no rewrite. Gesture, shape and selection logic are pure modules (`ink/gestures.ts`, `ink/shapes.ts`, `ink/select.ts`), unit-tested without a DOM. `engine.ts` routes pointer events to them. The renderer gains a per-item affine transform and opacity, used for live selection previews and translucent layers, so dragging a selection never rewrites the document until pen-up.

**Tech Stack:** Svelte 5 + TypeScript, WebGL2, Yjs, Vitest, Playwright, Tauri 2 (Rust, `crates/strata-format` for the version bump).

**Spec:** `C:\Users\tliu4\Downloads\claude-code-prompt-pen-notes-app.md` §3 (gestures + interaction) and the Phases list. Read `docs/DECISIONS.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN.md`, `docs/FORMAT.md` first.

## Owner rulings (2026-12-08)

- Typed text, images, sticky notes and lasso "convert to image" move to **phase 6** (PDF needs the same objects).
- Snapped shapes: an option, **Shapes stay editable** (default on). On: the stroke keeps a `shape` key, and selecting it later brings the handles back. Off: handles last until the next action, and no `shape` key is stored.
- Tool wheel opening: each of these is an option. **Finger press-and-hold** (default on), **right-click** (on), **shortcut key** (on, `Tab`), **press the pen button while hovering** (no tap), **pin the wheel in a corner** (off). Revised 2026-12-08: the tap-with-button variant is dropped. The hover press is offered on Android (S Pen reports the button while hovering; default on there). On desktop the option appears only after this device has actually reported a hovering pen with the barrel bit set (`buttons & 2` with no contact). Laptops whose pen driver doesn't report it never show it.

## Global Constraints

- Pen-first. Minimal chrome while drawing. Every common action within 2 taps. Touch targets ≥ 44 px. No modal dialogs during drawing. 60 fps transitions. Reuse `docs/DESIGN.md` tokens. Load `frontend-design` before Tasks 7, 9 and 10.
- Plugin principle: commands, palettes and shape recognisers register through the same registry a plugin would use (`registerCommand`, `registerPalette`, `registerShape`).
- Performance (owner cares about low-end hardware): dragging a selection of 1,000 strokes stays at 60 fps on the Galaxy Book (no document writes, no stamp re-derivation until pen-up). Shape recognition finishes in < 4 ms for a 2,000-point stroke. Drawing on the top opaque layer keeps the phase 1 append fast path (no full rebuild).
- Old notes open unchanged: a stroke with no `layer` key, or with an unknown one, belongs to the page's bottom layer. A page with no `layers` has one implicit layer, `"base"`, which is written only when the user first edits layers.
- Format version 3 (v0.5). v2 needs no conversion. Readers ignore unknown stroke keys.
- Prefs live in `LibraryStore.prefs` (localStorage), as in phase 4. They move to the settings store in phase 10.
- Tests: Vitest (`pnpm test`), `cargo test -p strata-format`, Playwright smoke (`pnpm test:e2e`). `pnpm check` clean.
- Log non-obvious choices in `docs/DECISIONS.md`. Phase ends with a CHANGELOG entry, tag `v0.5.0` and a summary under 10 lines. Ask before pushing the tag.
- Bash needs `export PATH="$HOME/.cargo/bin:$PATH"`. Work on branch `phase-5`.

## Review Focus

1. **A palm resting while a two-finger tap happens never undoes.** Taps count only fingers that came down within 150 ms of each other, while no pen is down and no touch is wider than the palm threshold. Test in Task 3.
2. **A tiny pinch that turns out to be a tap leaves the view exactly where it was.** The view is restored to its value at gesture start. Test in Task 3.
3. **Undo after a lasso move restores the strokes exactly**, with points bit-identical. The move is one undo step. Test in Task 6.
4. **Hiding or locking the layer you are drawing on**: pen-down on a locked or hidden active layer draws nothing and shows a 1.5 s inline hint on the layer button, not a dialog. Erase and lasso skip locked and hidden layers. Test in Task 2.
5. **Degenerate shapes** (a tap, a zero-length hold, all points collinear for an "ellipse", a 2-point stroke) return `null` or a line, and never NaN points. Test in Task 4.

---

## File Structure

| File | Responsibility |
|---|---|
| `doc/note.ts` | layer metadata, stroke `layer`/`opacity`/`shape` keys, batch stroke ops |
| `doc/layers.ts` (new) | pure layer helpers: order, bottom-layer fallback, defaults |
| `ink/renderer.ts` | per-item affine `xf` + `opacity`; layer groups for opacity < 1 |
| `ink/gestures.ts` (new) | multi-touch classifier: tap2, tap3, scrub, hold1, pinch; palm size |
| `ink/camera.ts` | rotation snap to 0/90/180/270 |
| `ink/shapes.ts` (new) | recognise, generate points, handles; `registerShape` |
| `ink/select.ts` (new) | lasso hit test, `Affine` math, selection handles |
| `ink/engine.ts` | routes input to the above; active layer; lasso and shape state |
| `commands.ts` (new) | `registerCommand`, keymap (remappable), dispatch |
| `components/LayersPanel.svelte`, `SelectionOverlay.svelte`, `ShapeHandles.svelte`, `ToolWheel.svelte`, `ColorPicker.svelte`, `ShortcutsPanel.svelte` (new) | UI |
| `routes/+page.svelte` | dockable rail, wiring |
| `doc/library.svelte.ts`, `components/Library.svelte` | new prefs and the Input options section |
| `crates/strata-format/src/lib.rs` | `FORMAT_VERSION = 3`, no-op migration |

---

### Task 1: Format v3: layers, stroke opacity and shape keys

**Files:**
- Create: `app/src/lib/doc/layers.ts`, `app/src/lib/doc/layers.test.ts`
- Modify: `app/src/lib/doc/note.ts`, `app/src/lib/ink/stroke.ts`, `crates/strata-format/src/lib.rs`, `docs/FORMAT.md`
- Test: `app/src/lib/doc/note.test.ts`, `crates/strata-format` tests

**Interfaces:**
- Produces (`layers.ts`):
  - `interface Layer { id: string; name: string; hidden: boolean; locked: boolean; opacity: number }`
  - `const BASE_LAYER: Layer = { id: "base", name: "Layer 1", hidden: false, locked: false, opacity: 1 }`
  - `readLayers(page: Y.Map<unknown>): Layer[]`: bottom to top. Missing or empty `layers` gives `[BASE_LAYER]`. Opacity is clamped to 0..1, and entries without an id are dropped.
  - `layerOf(strokeLayer: unknown, layers: Layer[]): string`: the stroke's layer id, or `layers[0].id` when it is missing or unknown.
- Produces (`NoteDoc`, each method one undo step):
  - `layers(page: number): Layer[]`
  - `addLayer(page: number, above?: string): string`: returns the new id. Name `Layer N`, where N is one more than the highest number in use.
  - `setLayer(page: number, id: string, patch: Partial<Omit<Layer, "id">>)`
  - `moveLayer(page: number, from: number, to: number)`
  - `deleteLayer(page: number, id: string)`: deletes the layer and its strokes. The last layer is never deleted.
  - `moveToLayer(page: number, ids: string[], layer: string)`
  - `deleteStrokes(page: number, ids: string[])`
  - `duplicateStrokes(page: number, ids: string[], dx: number, dy: number): string[]`: returns the new ids, inserted after the last original.
  - `rewriteStrokes(page: number, edits: { id: string; points: number[]; size?: number; shape?: ShapeSpec | null }[])`
  - `rehome(from: number, to: number, ids: string[], dx: number, dy: number)`: moves strokes to another page and offsets their points.
  - Any write to `layers` on a page that has none first pins `[BASE_LAYER]`, in the same transaction.
- `Stroke` gains `layer: string`, `opacity: number` (default 1) and `shape?: ShapeSpec` (type from Task 4; declare `type ShapeSpec = { kind: string; [k: string]: unknown }` here and narrow it in Task 4). `toY` writes `layer` always, `opacity` only when ≠ 1, and `shape` as a JSON string only when present. `fromY` reads them tolerantly: a bad `shape` is dropped.

- [ ] **Step 1: Write failing tests**: `layers.test.ts`: `readLayers` on a page with no `layers` gives `[BASE_LAYER]`; opacity `2` clamps to `1`; `layerOf(undefined, …)` and `layerOf("gone", …)` give the bottom id. `note.test.ts`: `addLayer` then `undo` leaves a page with no `layers` key; `deleteLayer` removes only that layer's strokes and undo brings them back; `moveToLayer` is one undo step; `duplicateStrokes` offsets points by (dx, dy) and makes new ids; `rewriteStrokes` followed by `undo` restores the points blob byte for byte; `rehome` moves a stroke between pages in one step; a v0.4 note (a stroke without `layer`) round-trips through `encode`/`load`.
- [ ] **Step 2: Run** `pnpm test -- layers note`: expect FAIL.
- [ ] **Step 3: Implement** the above. In Rust, set `FORMAT_VERSION = 3` and add a no-op step in `migrate` for 2 → 3. Add a Rust test: a v2 manifest reads and a v4 manifest is refused.
- [ ] **Step 4: Run** `pnpm test` and `cargo test -p strata-format`: expect PASS.
- [ ] **Step 5: Update** `docs/FORMAT.md`: version 3, the `layers` map list, and the stroke keys `layer`, `opacity` and `shape`.
- [ ] **Step 6: Commit** `feat(format): v3 layers, stroke opacity and shape keys`.

### Task 2: Layers in the engine and renderer

**Files:**
- Modify: `app/src/lib/ink/renderer.ts`, `app/src/lib/ink/engine.ts`
- Test: `app/src/lib/ink/engine.layers.test.ts` (pure parts: `drawOrder`, `canAppend`)

**Interfaces:**
- Consumes: Task 1 (`readLayers`, `layerOf`, `Stroke.layer`, `Stroke.opacity`).
- Produces:
  - `DrawItem` gains `xf?: Float32Array` (a 3×3 page-local → page-local affine, column-major, applied before `off`) and `opacity?: number`. The stamp and capsule shaders take `uXf` (identity by default). A stamp's radius is scaled by `sqrt(|det|)` of the transform. The composite pass multiplies by `opacity`.
  - `Renderer.rebuild(pages: PageDraw[], groups: Iterable<{ opacity: number; items: Iterable<DrawItem> }>)`: a group at opacity 1 draws straight into the layer. A group below 1 draws into a cleared `group` target (RGBA8, screen size, created lazily), then composites onto the layer at that opacity. Multiply strokes inside a translucent layer blend within that layer only.
  - `PageView` gains `layers: Layer[]`. Its `strokes` are in draw order: by layer, bottom to top, then by array order.
  - Exported pure helpers in `engine.ts`: `drawOrder(strokes: Stroke[], layers: Layer[]): Stroke[]` (hidden layers dropped) and `canAppend(layers: Layer[], layerId: string, strokes: Stroke[]): boolean`. `canAppend` is true when the target layer has opacity 1 and every higher layer is hidden or empty.
  - Engine: `activeLayer: string | null` (null means the top layer), set through `set({ activeLayer })`. If the current page lacks that id, its top layer is used. `EngineState` gains `layers: Layer[]` (the current page's), `activeLayer: string` and `blocked: "locked" | "hidden" | null` (set for 1.5 s after a refused pen-down).
  - Erase and hit tests skip strokes on locked or hidden layers.
- [ ] **Step 1: Write failing tests** for `drawOrder` (hidden dropped, order by layer then array) and `canAppend` (false when a visible non-empty layer is above, or when the target's opacity is below 1). Add the Review Focus 4 case: pen-down on a locked active layer leaves the stroke count unchanged and sets `blocked = "locked"`. Drive `onDown`/`onUp` through a `jsdom` canvas stub as `ScratchPad` tests do, or extract `beginAllowed(layer: Layer): "locked" | "hidden" | null` and test that.
- [ ] **Step 2: Run**: expect FAIL.
- [ ] **Step 3: Implement.** New strokes get `layer = active layer id`. `onPages`: keep the append fast path only when `canAppend`; otherwise invalidate.
- [ ] **Step 4: Run** `pnpm test`: PASS. Then a manual check in `strata-web`: draw on two layers, hide one, set the other to 50%.
- [ ] **Step 5: Commit** `feat(ink): layers in the renderer and engine`.

### Task 3: Touch gestures, rotation snap, finger mode, palm size

**Files:**
- Create: `app/src/lib/ink/gestures.ts`, `app/src/lib/ink/gestures.test.ts`
- Modify: `app/src/lib/ink/camera.ts` (+ test), `app/src/lib/ink/engine.ts`, `app/src/lib/doc/library.svelte.ts`

**Interfaces:**
- `camera.pinch(...)`: when `snap` is set, the angle snaps to the nearest multiple of 90° within ±4°.
- `gestures.ts`: `class TouchTracker` is a pure state machine driven by `down(id, x, y, t, w, h)`, `move(id, x, y, t)`, `up(id, t)` and `tick(t)`. It emits through a callback `(e: GestureEvent) => void`:
  - `{ kind: "tap", fingers: 2 | 3 }`: all fingers down within 150 ms of the first, all lifted within 250 ms of the first down, each moved < 10 px.
  - `{ kind: "scrub-start" }`, then `{ kind: "scrub", steps: number }` (signed; −1 per 32 px of mean leftward horizontal travel means undo), then `{ kind: "scrub-end" }`: two fingers held 500 ms with < 10 px of movement.
  - `{ kind: "hold", x, y }`: one finger held 450 ms with < 8 px of movement, while no other touch is down.
  - `{ kind: "pinch-start" }`: two fingers moved ≥ 10 px before any of the above fired.
  - `{ kind: "cancel" }`: a pen came down (`penDown()`), or a touch exceeded the palm size.
  - Palm: a touch with `width` or `height` > 40 CSS px is ignored for its whole life and cancels any pending tap.
- Engine:
  - Pinch starts immediately, as today, for responsiveness. On `tap`, the view returns to the value saved at the first touch-down (Review Focus 2), then undo runs (2 fingers) or redo (3 fingers). `scrub` calls undo or redo per step, and `EngineState` gains `scrub: number | null` for a chip ("Undo 3").
  - `hold` calls `onHold(x, y)` (the tool wheel, Task 10), only when the finger isn't drawing.
  - `fingerMode: "auto" | "draw" | "navigate"` (pref `finger`, default `"auto"`). Auto is the phase 1 rule: a finger draws until a pen is seen.
- [ ] **Step 1: Write failing tests**:
  - two fingers tap → `tap 2`; three → `tap 3`
  - a second finger landing 300 ms after the first → no tap
  - a wide (60 px) touch during a two-finger tap → no tap (Review Focus 1)
  - two fingers held 500 ms then dragged −70 px → `scrub-start`, then `scrub` events summing −2
  - one finger held 450 ms → `hold`
  - one finger moved 9 px then held → `hold`; moved 12 px → no hold
  - `penDown()` mid-gesture → `cancel`
  - `pinch(…)` at 88° → 90°, and at 84° → unchanged
- [ ] **Step 2: Run**: FAIL. **Step 3: Implement.** **Step 4: Run**: PASS.
- [ ] **Step 5: Commit** `feat(ink): tap undo/redo, undo scrub, 90° snap, finger mode, palm size`.

### Task 4: Shape recognition

**Files:**
- Create: `app/src/lib/ink/shapes.ts`, `app/src/lib/ink/shapes.test.ts`

**Interfaces:**
- `type ShapeSpec = { kind: "line"; a: Vec; b: Vec } | { kind: "arc"; a: Vec; m: Vec; b: Vec } | { kind: "circle"; c: Vec; r: number } | { kind: "ellipse"; c: Vec; rx: number; ry: number; rot: number } | { kind: "rect"; c: Vec; w: number; h: number; rot: number } | { kind: "polygon"; pts: Vec[] }`
- `recognize(points: number[] /* POINT_STRIDE */): ShapeSpec | null`
- `shapePoints(s: ShapeSpec, pressure: number, spacing = 2): number[]`: POINT_STRIDE output, tilt 0, and t increasing by 4 ms per point. Closed shapes repeat their first point at the end.
- `handles(s: ShapeSpec): Vec[]` and `moveHandle(s: ShapeSpec, i: number, to: Vec): ShapeSpec`. Handles: line a, b; arc a, m, b; circle c and an edge point (east); ellipse c plus the rx and ry ends; rect its four corners (dragging one keeps the opposite corner fixed and keeps `rot`) plus a rotate handle 24 units above the top edge; polygon its vertices.
- `registerShape({ kind, fit(points): { spec, error } | null })`: built-ins register through it. `recognize` keeps the lowest-error fit under its threshold.
- Algorithm (thresholds are fractions of the stroke's bounding-box diagonal `D`):
  - Fewer than 3 distinct points, or D < 4 → `null`.
  - **Closed** when the gap between the endpoints is < 15% of the path length.
  - Open: a **line** from the first to the last point when the max deviation from the chord is < 6% D. Otherwise an **arc** through the first, middle (by arc length) and last points when the Kåsa circle fit's RMS residual is < 4% of r. Otherwise a line anyway, because a hold means the user wants a clean shape.
  - Closed:
    1. Ramer–Douglas–Peucker with ε = 6% D on the closed loop. 3–8 corners with RMS distance to the polygon < 3% D → **polygon**. If it has 4 corners with every interior angle within 15° of 90°, it becomes a **rect** (rotated, axis from the longest side).
    2. Otherwise fit an ellipse: centre = mean, axes and rotation from PCA of the points, radii = √2 · the standard deviation along each axis. Radius ratio > 0.85 → **circle** (r = mean distance to the centre). Otherwise **ellipse**. Collinear points (minor radius < 2% D) → `null`.
- [ ] **Step 1: Write failing tests** using generated noisy inputs (seeded `rng.ts`, ±1.5% D jitter):
  - a straight line → `line`
  - a 120° arc → `arc`
  - a circle → `circle`, centre and r within 3%
  - a 2:1 ellipse rotated 30° → `ellipse`, rot within 5°
  - a rect rotated 20° → `rect`
  - a triangle → `polygon` with 3 points
  - a tap → `null`
  - a collinear "closed" stroke → `null`
  - `shapePoints` contains no NaN for r = 0
  - `moveHandle` on a rect corner keeps the opposite corner fixed
  - 2,000 points recognised in < 4 ms (`performance.now`, median of 5)
- [ ] **Step 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit** `feat(ink): shape recognition`.

### Task 5: Draw-and-hold snapping and shape handles

**Files:**
- Create: `app/src/lib/components/ShapeHandles.svelte`
- Modify: `app/src/lib/ink/engine.ts`, `app/src/routes/+page.svelte`, `app/src/lib/doc/library.svelte.ts`

**Interfaces:**
- Consumes: Task 4, `NoteDoc.rewriteStrokes`.
- Engine: during a stroke, if the pointer stays within 3 screen px for `holdMs` (pref `shapeHold`, default 500 ms, 0 = off), call `recognize` on the stroke so far. On a match, the active stroke's points become `shapePoints(spec, median pressure)`. While the pen stays down, further movement adjusts the shape: the moving end for a line or arc, the radius or scale for closed shapes, measured from the hold point. On pen-up the stroke commits with `shape` set when the pref `shapesEditable` (default true) is on, and the engine publishes `EngineState.shape: { page: number; id: string; spec: ShapeSpec } | null`.
- `ShapeHandles.svelte`: 44 px touch targets drawn as 12 px `--strata` rings at `toScreen(view, handle + page origin)`. Dragging regenerates the points (`shapePoints`) and shows them as the engine's active item; the stored stroke is hidden from the layer meanwhile. On release it calls `doc.rewriteStrokes` (one undo step). Handles go away on the next pen-down elsewhere, Escape or a tool change. With `shapesEditable` on, tapping a shape stroke with the lasso tool (Task 6) shows them again.
- [ ] **Step 1: Test** the pure part: extract `holdDetector(thresholdPx, ms)` → `{ feed(x, y, t): boolean }` into `shapes.ts`. Test: still for 500 ms → true; drifting 4 px → false.
- [ ] **Step 2–4:** fail, implement, pass. Manual check in `strata-web`: hold a wobbly circle, it snaps, then drag a handle and undo.
- [ ] **Step 5: Commit** `feat: draw-and-hold shape snapping with handles`.

### Task 6: Lasso selection and transforms

**Files:**
- Create: `app/src/lib/ink/select.ts`, `app/src/lib/ink/select.test.ts`, `app/src/lib/components/SelectionOverlay.svelte`
- Modify: `app/src/lib/ink/engine.ts`, `app/src/routes/+page.svelte`

**Interfaces:**
- `select.ts`:
  - `type Affine = Float32Array` (3×3 column-major); `IDENT`, `compose(a, b)`, `translate(dx, dy)`, `scaleAbout(cx, cy, sx, sy)`, `rotateAbout(cx, cy, rad)`, `applyPoints(m, points): number[]` (x, y only; pressure, tilt and t are kept), `uniformScale(m): number` (√|det|).
  - `pointInPolygon(poly: number[], x, y): boolean`
  - `lassoPick(poly: number[], strokes: Stroke[]): string[]`: a stroke is picked when ≥ 50% of its points lie inside, or for strokes under 4 points, any point.
  - `selectionBox(strokes: Stroke[]): { x0, y0, x1, y1 }`, from the bboxes.
  - `handleAt(box, m: Affine, view: View, sx, sy): "move" | "nw" | "ne" | "sw" | "se" | "rotate" | null` (44 px targets).
- Engine:
  - `Tool` gains `"lasso"`. A lasso stroke is drawn as a dashed `--strata` path by the overlay, not as ink.
  - On pen-up, `lassoPick` runs on the page where the lasso started, over visible unlocked layers. `EngineState.selection: { page: number; ids: string[]; box; xf: Affine } | null`.
  - While a selection exists, its strokes are left out of the layer rebuild (one rebuild on select) and drawn every frame as active items with `xf`.
  - Dragging inside the box moves. Corners scale uniformly about the opposite corner, or non-uniformly with Shift. The rotate handle sits 32 px above the top edge, snapping to 15° steps with Shift.
  - On release, one transaction calls `rewriteStrokes` (points through `applyPoints`, size × `uniformScale`; a shape spec gets the same transform). If the box's centre is now over another page, it calls `rehome` instead.
  - Selection actions on `SelectionOverlay` (a floating `--film` bar above the box, 44 px buttons): Colour (applies the picker's colour through `restyle`), Brush (applies the active brush), Duplicate (offset 16, 16, and the selection moves to the copies), Move to layer (menu), Delete. Escape or a tap outside clears the selection. Ctrl+C/V are out of scope (phase 6 clipboard).
  - Lasso tap on a stroke with a `shape` → shape handles (Task 5).
- [ ] **Step 1: Write failing tests**:
  - `pointInPolygon` on a concave polygon
  - `lassoPick` majority rule
  - `compose`/`applyPoints` round trip (rotate 90° about a point, then back, gives the identity within 1e-4)
  - `uniformScale(scaleAbout(…, 2, 2))` = 2
  - `handleAt` on a rotated box
  - Review Focus 3, via `NoteDoc` directly: `rewriteStrokes` with transformed points, then `undo`, gives byte-equal blobs
- [ ] **Step 2–4:** fail, implement, pass. Perf check: lasso 1,000 strokes in `perf-brushes.mjs`-style CDP and drag for 2 s. The frame time p95 must be < 16.7 ms. Add this as `app/scripts/perf-lasso.mjs`, which cleans up its notes.
- [ ] **Step 5: Commit** `feat: lasso select, move, scale, rotate, restyle, duplicate`.

### Task 7: Layers panel (load `frontend-design` first)

**Files:**
- Create: `app/src/lib/components/LayersPanel.svelte`
- Modify: `app/src/routes/+page.svelte`, `docs/DESIGN.md`

**Interfaces:** Consumes the Task 1 `NoteDoc` layer methods and Task 2 `EngineState.layers`/`activeLayer`/`blocked`.
- A rail button (stacked-sheets glyph, with a count badge when > 1 layer) opens a non-modal `--film` panel beside the rail, like `BrushPicker`. It closes on pen-down, Escape, or a second tap.
- Rows top to bottom: eye toggle, lock toggle, name (double-tap or F2 to rename inline), a precise opacity slider (0–100%), a drag grip to reorder (as in `PageManager`), and delete (confirm inline when the layer has strokes, no dialog). Tapping a row makes it active (2 px inset `--strata` ring). "Add layer" adds above the active one.
- `blocked` flashes the layer button with a lock or eye glyph for 1.5 s.
- [ ] Steps: build it, run `pnpm check`, check it manually, add a Playwright smoke step (add a layer, hide it, and the count badge shows 2), then commit `feat(ui): layers panel`.

### Task 8: Commands, remappable shortcuts, pen button

**Files:**
- Create: `app/src/lib/commands.ts`, `app/src/lib/commands.test.ts`, `app/src/lib/components/ShortcutsPanel.svelte`
- Modify: `app/src/routes/+page.svelte` (replace `onDocKey`'s hard-coded keys), `app/src/lib/ink/engine.ts` (drop `onKey` except Space), `app/src/lib/doc/library.svelte.ts`, `components/Library.svelte`

**Interfaces:**
- `registerCommand({ id: string; label: string; keys: string[]; run: () => void; when?: () => boolean })`. `keys` are normalised chords like `"Ctrl+Z"`, `"Shift+Ctrl+Z"`, `"Tab"`, `"["`; `Ctrl` matches ⌘ on macOS.
- `chordOf(e: KeyboardEvent): string`, `dispatch(e): boolean`, `bind(id, keys: string[])`, `resetBindings()`, `conflicts(chord): string[]`. User overrides persist in localStorage key `strata.keys`. Text inputs are never intercepted.
- Built-in commands and default keys:

  | Command | Keys |
  |---|---|
  | undo | Ctrl+Z |
  | redo | Shift+Ctrl+Z, Ctrl+Y |
  | reset view | Ctrl+0 |
  | quick slots 1–6 | 1–6 |
  | eraser | E |
  | lasso | L |
  | tool wheel | Tab |
  | size down / up | [ / ] |
  | layers | Ctrl+Shift+L |
  | delete selection | Delete, Backspace |
  | duplicate selection | Ctrl+D |
  | deselect | Escape |
  | new tab, close tab, library | existing keys from `onDocKey` |

- `ShortcutsPanel`: reached from Library options → Shortcuts. It lists commands. Clicking a key cap captures the next chord and shows conflicts inline, with "Reset all".
- Pref `penButton: "erase-cut" | "erase-whole" | "lasso" | "none"` (replaces `penEraser`; migrate `partial` → `erase-cut`, `stroke` → `erase-whole`). The eraser end keeps following the erase choice (`erase-cut` when the button is set to lasso or none).
- [ ] **Step 1: Write failing tests**: `chordOf` normalisation; a rebind persists and `dispatch` runs the new chord; a conflict is reported; input fields are ignored; the pref migration from `penEraser`.
- [ ] **Step 2–4:** fail, implement, pass. **Step 5: Commit** `feat: command registry, remappable shortcuts, pen button options`.

### Task 9: Toolbar: dock, collapse, opacity, colour picker (load `frontend-design` first)

**Files:**
- Create: `app/src/lib/components/ColorPicker.svelte`, `app/src/lib/color.ts`, `app/src/lib/color.test.ts`
- Modify: `app/src/routes/+page.svelte`, `app/src/lib/ink/engine.ts` (`opacity` like `color`), `docs/DESIGN.md`

**Interfaces:**
- `color.ts`: `hexToRgb`, `rgbToHex`, `rgbToHsl`, `hslToRgb` (round-trip within 1/255), `parseHex(s): string | null` (accepts `#abc`, `abc`, `#aabbcc`), `registerPalette({ id, name, colors })`, and the built-in palette "Ink" (DESIGN.md swatches). It also has a recents store (`pushRecent(hex)`, max 12, most recent first, deduped) and user palettes (create, rename, add the current colour, remove a colour), persisted in localStorage `strata.colors`.
- `ColorPicker`: an HSL square plus hue strip, and RGB/HSL/hex fields (tabs). Recents row, palette chips. Non-modal, opened from the rail's colour swatch.
- Engine `opacity` (0.05–1, default 1). New strokes store it. The rail gets a precise opacity slider under size.
- Rail docking: a 44 px grip at the rail's end. Dragging snaps to the left, right, top or bottom edge (horizontal layout on top and bottom). A collapse chevron shrinks it to the active brush sample plus an expand button. Pref `rail: { edge: "left" | "right" | "top" | "bottom"; collapsed: boolean }`. The chrome fade on pen-down still applies.
- [ ] **Step 1: Write failing tests** for the `color.ts` conversions, `parseHex` with bad input, and recents dedupe and cap.
- [ ] **Step 2–4:** fail, implement, pass. Playwright: dock the rail to the right, reload, and it is still on the right.
- [ ] **Step 5: Commit** `feat(ui): dockable rail, opacity, colour picker with recents and palettes`.

### Task 10: Radial tool wheel and its triggers (load `frontend-design` first)

**Files:**
- Create: `app/src/lib/components/ToolWheel.svelte`, `app/src/lib/components/wheel.ts`, `app/src/lib/components/wheel.test.ts`
- Modify: `app/src/routes/+page.svelte`, `app/src/lib/ink/engine.ts`, `app/src/lib/doc/library.svelte.ts`, `components/Library.svelte`

**Interfaces:**
- `wheel.ts` (pure): `segmentAt(dx, dy, inner: number, outer: number, n: number): number | null` and `arcValue(dx, dy, from: number, to: number): number | null` (0..1 along an arc, in radians, 0 = east, clockwise on screen).
- `ToolWheel` is 248 px across. The centre (72 px) shows the active brush sample, and tapping it closes the wheel. The ring has 8 segments: quick slots 1–6, eraser and lasso. Left outer arc: size. Right outer arc: opacity. Bottom: the 5 most recent colours plus a "more" button that opens `ColorPicker`. Undo and redo sit as two small buttons at the top. The wheel is placed centred on the trigger point and clamped inside the window. It closes on a selection, Escape, a tap outside or pen-down elsewhere. `prefers-reduced-motion` turns off its 120 ms scale-in.
- Triggers, each a pref, in a new **Input** section of Library options alongside finger mode, pen button, shape hold and shapes editable:
  - `wheelHold` (true): `TouchTracker` `hold`.
  - `wheelRightClick` (true): mouse `button === 2` on the canvas.
  - The `tool wheel` command (Tab), at the pointer's last position, or the canvas centre.
  - `wheelPenHover` (Android default true; desktop false, and its option is hidden until `hoverButtonSeen` is true): a `pointermove` from a pen not in contact (`buttons & 1 === 0`, pressure 0) whose `buttons & 2` goes from 0 to 1 opens the wheel at the pen's position. `hoverButtonSeen` (a persisted pref) becomes true the first time such an event arrives. Erasing with the button held while touching is unchanged.
  - `wheelPinned` (false): the wheel sits docked in the corner opposite the rail at 70% scale, always visible.
- [ ] **Step 1: Write failing tests** for `segmentAt` (each of the 8 centres, inside the inner radius → null) and `arcValue` (ends → 0 and 1, outside the arc → null). Add the hover rule as a pure `hoverPress(prevButtons: number, e: { buttons: number; pressure: number; pointerType: string }): boolean`. Tests: a hovering pen going from 0 to 2 → true; already 2 → false; in contact (buttons 3) → false; a mouse → false.
- [ ] **Step 2–4:** fail, implement, pass. Playwright: right-click the canvas, the wheel appears, click the lasso segment, and the tool is lasso.
- [ ] **Step 5: Commit** `feat(ui): radial tool wheel with configurable triggers`.

### Task 11: Docs, verification, critique, release

- [ ] Update `docs/ARCHITECTURE.md` (phase 5 section: gestures, shapes, selection, layers, commands), `docs/DECISIONS.md` (layer model, gesture thresholds, tap view restore, selection preview by transform, shape thresholds, 90° snap, pen-button tap, wheel triggers, mixed content moved to phase 6), and `docs/DESIGN.md` (wheel, layers panel, selection bar, colour picker, docked rail).
- [ ] `pnpm test`, `pnpm check`, `cargo test --workspace`, `pnpm test:e2e`: all green.
- [ ] Native check (`pnpm tauri dev` with CDP; see memory notes): pen draws on the active layer, a lasso move followed by undo, a wheel right-click, two-finger tap undo via CDP `Input.dispatchTouchEvent`. Run `perf-lasso.mjs` and record its numbers in ARCHITECTURE.md.
- [ ] Android emulator: build the debug APK, install it on `strata36`, smoke-test the wheel hold and the layers panel. Note that the emulator's frame rate isn't representative.
- [ ] **design-critique** and **accessibility-review** skills on screenshots (desktop native CDP + emulator). Fix the findings.
- [ ] CHANGELOG `0.5.0`, version bump in `package.json`, `tauri.conf.json` and `Cargo.toml`s. Merge `phase-5` → `main`, tag `v0.5.0` locally. **Ask before pushing.**
- [ ] Summary under 10 lines: what works, what's stubbed, what's next.
