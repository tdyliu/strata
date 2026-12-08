# Phase 4: Brush Engine, Brush Editor, Default Brush Set — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the three hard-coded brushes with a data-driven brush engine (tips, grain, jitter, dynamics, stabilizer, taper, buildup), a brush editor with a live scratch pad, a brush library with sets and packs, and the spec's default brush set, while every existing note keeps its exact look.

**Architecture:** A brush is a plain JSON `BrushDef`. Notes snapshot every brush they use into a Yjs `brushes` map keyed by the def's content hash, and a stroke's `brush` key is that hash, so editing a library brush never changes old ink (owner's choice, 2026-12-07). Every brush, "ribbon" or "stamp", renders through the existing stamp → coverage → composite pipeline, extended to per-stamp angle and hue, image tips, two grain modes, and MAX (flat) or OVER (buildup) accumulation. The device brush library is JSON plus PNGs in the app config folder, managed through Rust commands.

**Tech Stack:** Svelte 5 + TypeScript, WebGL2, Yjs, Vitest, Playwright, Tauri 2 (Rust), `zip` crate (already in `crates/strata-format`).

**Spec:** `C:\Users\tliu4\Downloads\claude-code-prompt-pen-notes-app.md` §2 (brush engine) and the Phases list. Also read `docs/DECISIONS.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN.md`, `docs/FORMAT.md` first.

## Global Constraints

- Strokes stay re-editable: brush, colour, size and smoothing of an existing stroke can change after drawing. Points stay raw. All smoothing and dynamics are applied when stamps are emitted.
- Infinite zoom without pixelation: tips are sampled per device pixel, never baked at a fixed resolution larger than the image tip itself.
- No Fabric/Konva. WebGL2 only.
- UX: pen-first, minimal chrome while drawing, every common action reachable in ≤2 taps, touch targets ≥44px on Android, 60fps+ transitions, no modal dialogs during drawing.
- Reuse the tokens in `docs/DESIGN.md`. Load `frontend-design` before Tasks 10–11.
- Unit tests for brush math (Vitest, `pnpm test`), Rust tests for packs (`cargo test -p strata-format`), Playwright smoke (`pnpm test:e2e`).
- Plugin principle: built-ins go through the same registry a plugin would use (`registerBrushSet`).
- Log non-obvious choices in `docs/DECISIONS.md`. Phase ends with a CHANGELOG entry, tag `v0.4.0` and a summary under 10 lines. Ask before pushing the tag.
- Bash needs `export PATH="$HOME/.cargo/bin:$PATH"`.
- Performance budget (owner, 2026-12-07: "perform well even on limited resources"): live drawing adds < 1 ms of CPU per pointer event on a 4×-throttled CPU; a 300-unit pen stroke stores ≤ 400 stamps; 10k pen strokes hold ≤ 100 MB of stamp data (CPU + GPU); buildup brushes stay at 60 fps while drawing on the emulator.

## Review Focus

1. **A reopened note renders the same stamps as when it was drawn**, including scatter and jitter. Jitter is seeded from the stroke id, never `Math.random()`. Test in Task 3.
2. **v0.3 notes (brush `"pen" | "pencil" | "marker"`) look exactly as before.** The legacy defs reproduce the old `stampParams` output. Test in Task 5.
3. **A note whose snapshot is missing or corrupt still opens**, with the missing brush drawn as the legacy pen and no throw. Test in Task 5.
4. **A tap (one point, zero length) still leaves a dot** with taper, stabilizer and lag at their maximum. Test in Task 3.
5. **Hostile brush JSON** (NaN, negatives, huge spacing counts, unknown keys, a 50 MB tip) is clamped or rejected, never crashes, and never emits millions of stamps. Tests in Tasks 1 and 9.

---

## File Structure

New `app/src/lib/brush/` folder; `ink/brushes.ts` shrinks to a re-export shim, then goes away.

| File | Responsibility |
|---|---|
| `brush/def.ts` | `BrushDef` type, `normalize()`, `brushHash()` |
| `brush/dynamics.ts` | inputs (pressure/tilt/velocity) → outputs via curves |
| `brush/rng.ts` | seeded PRNG (mulberry32) |
| `brush/emitter.ts` | `StampEmitter` v2: stabilizer, spacing, scatter, jitter, angle, taper |
| `brush/defaults.ts` | default set + legacy defs, `registerBrushSet` registry |
| `brush/erase.ts` | partial-erase stroke splitting |
| `brush/library.svelte.ts` | device library store (sets, duplicate, reset, active brush) |
| `brush/pack.ts` | pack (de)serialisation glue to Rust |
| `ink/renderer.ts` | stamp pass v2, per-brush GPU resources |
| `doc/note.ts` | `brushes` map, legacy migration, `restyle()` |
| `crates/strata-format/src/pack.rs` | `.strata-brushes` zip read/write |
| `app/src-tauri/src/lib.rs` | library + pack commands |
| `components/BrushEditor.svelte`, `components/BrushPicker.svelte` | UI |

---

### Task 1: BrushDef schema, normalisation, content hash

**Files:**
- Create: `app/src/lib/brush/def.ts`, `app/src/lib/brush/def.test.ts`

**Interfaces:**
- Produces:
```ts
export type Input = "none" | "pressure" | "tilt" | "velocity";
export interface Dyn { input: Input; curve: PressureSpec; min: number } // output = lerp(min, 1, curve(input))
export interface BrushDef {
  v: 1;
  name: string;
  tip: { image: string | null; hardness: number; roundness: number }; // image = asset sha (hex) or null for procedural round
  angle: { mode: "fixed" | "follow" | "tilt"; deg: number };
  spacing: number;                       // fraction of diameter, clamp [0.02, 4]
  scatter: number;                       // fraction of diameter, [0, 4]
  jitter: { size: number; opacity: number; hue: number; angle: number }; // each [0, 1]; hue in turns, angle in half-turns
  grain: { image: string | null; strength: number; scale: number; mode: "moving" | "stamped" }; // image null = procedural noise
  dynamics: { size: Dyn; opacity: Dyn; flow: Dyn; hue: Dyn };
  stabilizer: { streamline: number; lag: number }; // streamline [0,1], lag world units [0, 50]
  taper: { in: number; out: number };    // world-unit lengths [0, 200]
  size: { min: number; max: number; default: number }; // UI limits, world units
  opacity: number;                       // whole-stroke, [0, 1]
  flow: number;                          // per-stamp, [0, 1]
  buildup: boolean;                      // OVER accumulation within the stroke instead of MAX
  blend: "normal" | "multiply";
  eraser: null | "stroke" | "partial";
}
export function normalize(raw: unknown): BrushDef | null;   // null if not an object or v !== 1; otherwise clamps every field, fills defaults, drops unknown keys
export function brushHash(def: BrushDef): Promise<string>;  // SHA-256 of canonical JSON (sorted keys), first 16 hex chars
export const MAX_STAMPS_PER_STROKE = 200_000;
```

- [ ] **Step 1: Write failing tests** in `def.test.ts`:
  - `normalize({v:1})` returns a full def with `spacing` 0.1, `flow` 1, `opacity` 1, `eraser` null.
  - `normalize({v:1, spacing: NaN, scatter: -3, flow: 9, extra: 1})` → `spacing` 0.1 (default), `scatter` 0, `flow` 1, and no `extra` key.
  - `normalize({v:2})`, `normalize("x")` and `normalize(null)` → `null`.
  - `await brushHash(a) === await brushHash(normalize(JSON.parse(JSON.stringify(a))))`, even with keys inserted in a different order.
  - Changing one field changes the hash. The hash matches `/^[0-9a-f]{16}$/`.
- [ ] **Step 2:** `pnpm test src/lib/brush/def.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement.** Use `crypto.subtle.digest`. For canonical JSON, recursively sort object keys. Validate curves with the existing `isPressureSpec`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `brush: BrushDef schema, normalize, content hash`.

### Task 2: Dynamics and seeded RNG

**Files:**
- Create: `app/src/lib/brush/dynamics.ts`, `app/src/lib/brush/rng.ts`, `app/src/lib/brush/dynamics.test.ts`

**Interfaces:**
- Consumes: `Dyn`, `BrushDef` (Task 1); `compile` from `ink/pressure.ts`.
- Produces:
```ts
export interface Sample { p: number; tilt: number; vel: number } // tilt 0..1 (|tilt|/70°), vel 0..1 (world units/ms ÷ 2, clamped)
export type DynFn = (s: Sample) => number;
export function compileDyn(d: Dyn, userPressure: (p: number) => number): DynFn; // "pressure" input runs through the user's pressure curve first, then d.curve
export function rng(seed: string): () => number; // mulberry32 seeded by FNV-1a of seed, output [0,1)
```

- [ ] **Step 1: Failing tests:**
  - `compileDyn({input:"none", curve:{kind:"exp",k:0}, min:0.3}, id)` gives 1 for any sample.
  - With input pressure, `min` 0.2 and a linear curve, `p` 0 → 0.2 and `p` 1 → 1.
  - Velocity input reads `s.vel`; tilt input reads `s.tilt`.
  - `rng("a")` gives the same first 5 numbers twice; `rng("a")` and `rng("b")` differ; every value is in [0,1).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5:** Commit `brush: dynamics curves and seeded rng`.

### Task 3: StampEmitter v2

**Files:**
- Create: `app/src/lib/brush/emitter.ts`, `app/src/lib/brush/emitter.test.ts`
- Modify: `app/src/lib/ink/brushes.ts` (becomes `export { StampEmitter } from "../brush/emitter"` plus legacy exports still used, until Task 5 removes them)

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
```ts
export const STAMP_STRIDE = 6; // x, y, r, a, angle (rad), hue (turns offset)
export class StampEmitter {
  constructor(def: BrushDef, size: number, pressure: (p: number) => number, seed: string);
  stamps: Float32Array; count: number; bbox: Float32Array;
  add(x: number, y: number, p: number, tiltX: number, tiltY: number, t: number): void;
  finish(): void;   // applies taper-out to the tail and flushes the lag tail to the last real point; idempotent
  clone(): StampEmitter;
}
export function emitAll(def: BrushDef, size: number, pressure: (p: number) => number, seed: string, points: ArrayLike<number>): StampEmitter; // POINT_STRIDE input, calls finish()
```
- Behaviour that the tests pin:
  - Streamline = exponential moving average with weight `1 - streamline*0.9`. Lag is a pulled string: the brush moves only once the input is more than `lag` away. `finish()` draws the brush to the final input point so nothing is lost.
  - Step = `max(spacing * 2r, 0.05)`. If the stroke would exceed `MAX_STAMPS_PER_STROKE`, the step grows so the count stays under it.
  - Taper scales r by `smoothstep(0, taper.in, distFromStart)`, and for the out end by the same against the distance to the end. Live drawing can't know the end, so `finish()` rewrites the trailing stamps within `taper.out`.
  - Jitter and scatter draw from `rng(seed)` in stamp order. Scatter offsets perpendicular to the stroke direction.
  - Angle: `fixed` = deg; `follow` = segment direction + deg; `tilt` = `atan2(tiltY, tiltX)` + deg.

- [ ] **Step 1: Failing tests:**
  - **Determinism (Review Focus 1):** two `emitAll` runs with the same seed and `jitter` all 0.5, `scatter` 1 produce identical `stamps.slice(0, count*6)`. A different seed differs.
  - **Tap (Review Focus 4):** a single point with `taper` {in:200,out:200} and `stabilizer` {streamline:1,lag:50} → `count >= 1` and `stamps[2] > 0`.
  - **Spacing:** a 100-unit straight line, size 10, spacing 0.1 → stamps 2 units apart ±1e-3.
  - **Stamp cap (Review Focus 5):** a 1e6-unit line with spacing 0.02 and size 0.1 → `count <= MAX_STAMPS_PER_STROKE`.
  - **Taper:** with taper in 20, the first stamp's r is less than 10% of a mid-stroke r; after `finish()` the same holds at the tail with taper out.
  - **Lag:** lag 10 and points along x at 0..30 → before `finish()` the last stamp x ≤ 20 + 1e-3; after, it reaches 30.
  - **Angle follow:** a line along +y with mode follow, deg 0 → angle ≈ π/2.
- [ ] **Step 2:** `pnpm test src/lib/brush/emitter.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** → PASS. Also run `pnpm test` (all): the old `brushes.test.ts` may now fail on stride; leave it failing only if Task 5 replaces it, otherwise adapt it.
- [ ] **Step 5:** Commit `brush: emitter v2 with stabilizer, jitter, taper, angle`.

### Task 3b: Ribbon mode (capsule segments)

Measured after Task 3: a 300-unit pen stroke at size 4 emits about 2,300 dense stamps (55 KB), so 10k strokes would hold over 500 MB. Hard round brushes don't need dense stamps: the renderer can draw a tapered capsule between consecutive nodes.

**Files:** Modify `app/src/lib/brush/emitter.ts`, `emitter.test.ts`.

**Interfaces:**
- Produces: `export function isRibbon(def: BrushDef): boolean`. It's true when the brush has no tip image, hardness ≥ 0.95, roundness 1, scatter 0, all jitter 0, no buildup and no stamped grain. Also `StampEmitter.ribbon: boolean`. In ribbon mode, stamps are capsule *nodes*: one at every brush position, plus fill nodes at most 4·r apart. The renderer (Task 4) draws a capsule from node i−1 to node i.
- [ ] **Step 1: Failing tests:**
  - `isRibbon` is true for a default def, and false with scatter, jitter, buildup or an image tip.
  - A 300-unit pen stroke (size 4, 200 input points) in ribbon mode emits ≤ 400 nodes.
  - An L-shaped path has a node exactly at the corner.
  - Consecutive nodes are ≤ 4·r + 1e-3 apart.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `brush: ribbon mode emits capsule nodes`.

### Task 4: Renderer stamp pass v2

**Files:**
- Modify: `app/src/lib/ink/renderer.ts` (STAMP_VS, STAMP_FS, COMPOSITE_FS, `DrawItem`, `upload`, `draw`)
- Test: `app/tests/smoke.spec.ts` (pixel check), manual CDP screenshot

**Interfaces:**
- Consumes: `STAMP_STRIDE`, `BrushDef`.
- Produces: `DrawItem` gains `def: BrushDef` and `hash: string` in place of `brush: Brush`. `Renderer.setAsset(sha: string, png: Uint8Array): Promise<void>` uploads a tip or grain image once, cached by sha. A missing asset falls back to the procedural round tip or noise grain.
- Shader decisions:
  - The coverage target becomes RGBA8 premultiplied. The stamp FS outputs `vec4(rgb * cov, cov)`, where rgb is the stroke colour with the per-stamp hue offset applied in HSL.
  - Per-stroke accumulation: `blendEquation(MAX)` when `!def.buildup`, else `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)`.
  - Tip: procedural ellipse (`roundness` squashes local y, rotated by the stamp angle, edge softness from `hardness`), or the image tip sampled with the same rotation. Image alpha is coverage.
  - Grain: `moving` samples at world coordinates × `scale` (the current behaviour). `stamped` samples at tip-local coordinates.
  - COMPOSITE_FS reads the premultiplied texel × `def.opacity`. `multiply` keeps the existing blend func.
  - Strokes with `def.eraser` are never drawn.
  - Ribbon strokes draw one instanced quad per node pair (two attribute pointers into the same buffer, offset by one node), shaded by tapered-capsule distance. A one-node stroke draws a dot.
  - Once a finished stroke is uploaded, its CPU stamp array is dropped (bbox and count are kept). Hit tests and partial erase rebuild stamps on demand from the points.
- [ ] **Step 1:** Add a Playwright test, `renders a buildup stroke darker where it overlaps`. Draw an airbrush-like def (buildup, flow 0.2) over the same path twice through `window.__strata`, then read pixels: the centre alpha must be greater than after one pass.
- [ ] **Step 2:** `pnpm test:e2e` → FAIL.
- [ ] **Step 3:** Implement the shader and draw changes.
- [ ] **Step 4:** `pnpm test:e2e` → PASS. Run a native CDP check (see memory notes): draw pen, pencil and marker in v0.3 and confirm the look is unchanged by eye against a screenshot taken before the change.
- [ ] **Step 5:** Commit `ink: renderer v2 with tips, grain modes, hue, buildup`.

### Task 5: Note model: brush snapshots, legacy migration, restyle

**Files:**
- Modify: `app/src/lib/doc/note.ts`, `app/src/lib/doc/note.test.ts`, `app/src/lib/ink/engine.ts` (`item()`, stroke start), `app/src/lib/ink/stroke.ts` (`brush: string`, stamps stride 6, `hitStroke` stride)
- Create: `app/src/lib/brush/defaults.ts` (legacy part only here: `LEGACY: Record<"pen"|"pencil"|"marker", BrushDef>`)
- Modify: `crates/strata-format` migration (formatVersion 1 → 2: the container is unchanged, a no-op step), `docs/FORMAT.md`
- Delete: `app/src/lib/ink/brushes.ts`, `brushes.test.ts` (move any still-valid tests into `emitter.test.ts`)

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces in `note.ts`:
```ts
export function useBrush(doc: Y.Doc, def: BrushDef): Promise<string>;   // writes hash → JSON into doc.getMap("brushes") if absent; returns hash
export function brushOf(doc: Y.Doc, key: string): BrushDef;              // legacy id → LEGACY[id]; hash → normalize(JSON); missing/corrupt → LEGACY.pen
export function restyle(doc: Y.Doc, page: string, ids: string[], patch: Partial<{ brush: string; color: string; size: number }>): void; // one transaction = one undo step
```
- Asset images referenced by a def go into the tab's `files` under `assets/brushes/<sha>.png`. `useBrush` takes them from the library (Task 8) through a callback the engine supplies: `getAsset(sha): Uint8Array | undefined`.
- formatVersion becomes 2, so v0.3 refuses new files instead of drawing every brush as a pen. Reading v1 files stays supported.
- [ ] **Step 1: Failing tests** in `note.test.ts`:
  - **Legacy look (Review Focus 2):** for each legacy id, the `emitAll(LEGACY[id], ...)` stamps for a fixed 20-point path match a fixture captured from v0.3's `StampEmitter` (x, y, r, a) within 1e-4. Capture the fixture **before** deleting `brushes.ts`, into `app/src/lib/brush/__fixtures__/legacy-stamps.json`.
  - **Missing snapshot (Review Focus 3):** a stroke with brush `"deadbeefdeadbeef"` and no map entry → `fromY` returns a stroke drawn as `LEGACY.pen`; `brushOf` on corrupt JSON also gives `LEGACY.pen`.
  - `useBrush` is idempotent: called twice, it leaves one map entry.
  - `restyle` changes colour on two strokes, and one `undo()` restores both.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `pnpm test` and `cargo test -p strata-format` → PASS.
- [ ] **Step 5:** Commit `doc: per-note brush snapshots, legacy brushes, restyle, format v2`.

### Task 6: Default brush set and brush registry

**Files:**
- Modify: `app/src/lib/brush/defaults.ts`; Create: `app/src/lib/brush/defaults.test.ts`
- Create: `app/static/brushes/*.png` (grain textures: `chalk-grain.png`, `pencil-grain.png`, each ≤64 KB, made procedurally by a committed script `app/scripts/make-brush-textures.mjs`)

**Interfaces:**
- Produces:
```ts
export interface BrushSet { id: string; name: string; brushes: { id: string; def: BrushDef }[] }
export function registerBrushSet(set: BrushSet): void;
export function brushSets(): readonly BrushSet[];
export const DEFAULT_SET_ID = "strata.default";
```
- The default set, in order: Pencil 2H, HB, 2B, 4B, 6B (grain moving, opacity dynamics on pressure; harder pencils lighter and thinner, softer pencils darker, wider and grainier), Fineliner (no dynamics, hard round), Ballpoint (slight pressure size, opacity 0.9, light grain), Fountain (angle fixed 40°, roundness 0.25, pressure size, taper), Marker (flat, multiply, opacity 0.5, matching legacy), Highlighter (roundness 0.3, angle fixed 0°, multiply, yellow default in the picker), Airbrush (hardness 0, buildup, flow 0.08), Watercolor (soft tip, buildup, flow 0.15, hue jitter 0.02, multiply), Chalk (grain image stamped, strength 0.8, scatter 0.1), Eraser (stroke), Eraser (partial). Stable ids `strata.<slug>`.
- [ ] **Step 1: Failing tests:** every def `normalize`s to itself (deep equal); all hashes are unique; the set has 15 brushes; ids are unique; `registerBrushSet` with an existing id replaces it, not duplicates.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `brush: default brush set and registry`.

### Task 7: Partial eraser

**Files:**
- Create: `app/src/lib/brush/erase.ts`, `app/src/lib/brush/erase.test.ts`
- Modify: `app/src/lib/ink/engine.ts` (`eraseAlong`, eraser selection from the active def's `eraser` field; the pen-end eraser and barrel button keep the stroke eraser)

**Interfaces:**
- Produces:
```ts
/** Removes the parts of a stroke's input polyline within `rad` of segment a→b (page-local). Returns the surviving runs (POINT_STRIDE arrays, ≥2 points each, or 1 point if the original was a dot). New end points are interpolated at the cut (pressure, tilt, t lerped). */
export function cutStroke(points: ArrayLike<number>, ax: number, ay: number, bx: number, by: number, rad: number): number[][] | null; // null = untouched
```
- Engine: in one transaction per erase gesture, replace each cut stroke with one new stroke per run (new ids, same brush/colour/size/pressure).
- [ ] **Step 1: Failing tests:** cutting the middle of a straight 0..100 line with a disc at x=50, r=5 → 2 runs ending/starting at x≈45 and x≈55 (±0.5). A disc away from the stroke → `null`. A disc covering the whole stroke → `[]`. A dot inside the disc → `[]`.
- [ ] **Step 2–4:** FAIL → implement → PASS. Then check by hand in the preview that partial erase + undo restores the original stroke in one step.
- [ ] **Step 5:** Commit `brush: partial eraser`.

### Task 8: Device brush library

**Files:**
- Modify: `app/src-tauri/src/lib.rs` (commands), Create: `app/src-tauri/src/brushlib.rs`
- Create: `app/src/lib/brush/library.svelte.ts`, `app/src/lib/brush/library.test.ts`

**Interfaces:**
- Rust: `brushlib_load(app) -> Result<Option<String>, String>` (the JSON text of `<appConfigDir>/brushes/library.json`), `brushlib_save(app, json: String)`, `brushlib_put_asset(app, sha: String, bytes: Request)` (rejects >4 MB), `brushlib_get_asset(app, sha) -> Response`.
- TS:
```ts
export interface LibBrush { id: string; base: string | null; def: BrushDef }   // base = built-in id it derives from, for Reset
export interface LibSet { id: string; name: string; brushes: LibBrush[] }
export class BrushLibrary {            // $state-backed
  sets: LibSet[]; active: string;      // active LibBrush id
  quick: string[];                     // up to 6 quick-slot brush ids
  load(): Promise<void>;               // empty file → seeded from brushSets()
  update(id: string, def: BrushDef): void;
  duplicate(id: string): string;
  reset(id: string): void;             // only when base != null
  remove(id: string): void;
  addSet(name: string): string; moveBrush(id: string, toSet: string, index: number): void;
}
export const library: BrushLibrary;
```
- Saves are debounced (500 ms) and written whole. Built-in updates in later app versions don't overwrite user entries; `reset` pulls the current built-in.
- [ ] **Step 1: Failing tests** with the IPC mocked: a fresh `load()` seeds 15 brushes in one set; `duplicate` then `update` leaves the original unchanged; `reset` restores the base def; `remove` of the active brush moves `active` to its neighbour.
- [ ] **Step 2–4:** FAIL → implement → PASS (`pnpm test`, `cargo build`).
- [ ] **Step 5:** Commit `brush: device brush library`.

### Task 9: Brush pack import/export

**Files:**
- Create: `crates/strata-format/src/pack.rs` (+ `#[cfg(test)]`), Modify: `crates/strata-format/src/lib.rs`, `app/src-tauri/src/lib.rs`
- Create: `app/src/lib/brush/pack.ts`

**Interfaces:**
- Pack file `.strata-brushes` = zip of `pack.json` (`{ v: 1, sets: LibSet[] }`) + `assets/<sha>.png`.
- Rust: `pub fn write_pack(json: &str, assets: &[(String, Vec<u8>)]) -> Result<Vec<u8>>`, `pub fn read_pack(bytes: &[u8]) -> Result<(String, Vec<(String, Vec<u8>)>)>`. Reject: more than 500 entries, any entry over 4 MB uncompressed, a total over 64 MB, names outside `pack.json` and `assets/[0-9a-f]{64}.png`.
- TS: `exportPack(setIds: string[]): Promise<void>` (save dialog); `importPack(): Promise<number>` (open dialog; returns the number of brushes added). Imported defs go through `normalize`; a null result skips that brush. Imported sets get new ids; asset sha is verified against its bytes.
- [ ] **Step 1: Failing Rust tests:** a round trip keeps the JSON and assets; a zip with `../evil` is rejected; an entry with declared size 5 MB is rejected; a pack with 501 entries is rejected (Review Focus 5).
- [ ] **Step 2–4:** `cargo test -p strata-format pack` FAIL → implement → PASS.
- [ ] **Step 5:** Commit `format: brush packs`.
- Procreate `.brushset` / ABR import stays a stretch goal; log the deferral in DECISIONS.

### Task 10: Brush picker and quick slots (load `frontend-design` first)

**Files:**
- Create: `app/src/lib/components/BrushPicker.svelte`
- Modify: `app/src/routes/+page.svelte` (replace the `BRUSH_IDS` rail buttons), `app/src/lib/components/BrushSample.svelte` (takes `def: BrushDef`), `app/src/lib/ink/engine.ts` (`tool` → `brush: LibBrush`)

**Interfaces:**
- Consumes: `library` (Task 8), `useBrush` (Task 5).
- The rail shows the `quick` slots as `BrushSample` buttons (≥44 px). Tapping the active slot again opens `BrushPicker`, a popover with sets as tabs and brushes as samples, plus Edit, Duplicate and Add to quick slots. That makes any brush 2 taps away. The popover never opens on its own while drawing, and pen-down on the canvas closes it.
- On stroke start, the engine calls `useBrush(doc, def)` and stores the hash.
- [ ] **Step 1:** Add Playwright test `picks a brush from the picker in two taps`: tap the active slot, tap "Fountain", draw, and assert the last stroke's def name is "Fountain" via `window.__strata`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `ui: brush picker and quick slots`.

### Task 11: Brush editor with live scratch pad (load `frontend-design` first)

**Files:**
- Create: `app/src/lib/components/BrushEditor.svelte`, `app/src/lib/components/ScratchPad.svelte`
- Modify: `app/src/lib/components/CurveEditor.svelte` (accept a `Dyn` curve plus an axis label, as well as the user pressure curve)

**Interfaces:**
- Consumes: `library.update`, `CurveEditor`, `Renderer`.
- The editor is a side panel (not modal) with sections: Tip (procedural/image import, hardness, roundness, angle mode + deg), Grain (image/noise, mode, strength, scale), Stroke (spacing, scatter, jitter ×4), Dynamics (four rows: output → input picker + curve + min), Stabilizer & taper, Size & opacity (min/max/default, opacity, flow, buildup, blend). It also has Duplicate, Reset (only when there's a base) and Export.
- ScratchPad is its own small `InkEngine` on a throwaway Y.Doc. Every edit re-emits its strokes from stored points (it's the same re-edit path notes use), so a change shows on the next frame. A Clear button.
- Image tip import: the file dialog reads a PNG, `brushlib_put_asset` stores it, and the luminance → alpha conversion happens once at import.
- Edits write to the library (debounced). Old strokes in notes don't change: they keep their snapshot.
- [ ] **Step 1:** Playwright test `editor change re-renders scratch pad`: open the editor on Pen, draw on the scratch pad, drag Size max, and assert the scratch stroke's bbox width grows.
- [ ] **Step 2–4:** FAIL → implement → PASS. Run `accessibility-review` on the editor: labels on every slider, keyboard reachable.
- [ ] **Step 5:** Commit `ui: brush editor with live scratch pad`.

### Task 12: Docs, verification, release

**Files:** `docs/DECISIONS.md`, `docs/FORMAT.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN.md` (editor/picker components), `CHANGELOG.md`, app version bumps (`package.json`, `tauri.conf.json`, `Cargo.toml`).

- [ ] **Step 1:** Add decisions: snapshot-by-hash (owner's choice); all brushes are stamps (no separate ribbon mesher, because dense hard stamps with a rotated elliptical tip cover pens and calligraphy); RGBA coverage with MAX/OVER; seeded jitter; dynamics curves reuse the monotone spline instead of bezier handles (the spline can't overshoot, which matches the pressure curve); input denoise (One Euro) stays at capture while the brush stabilizer is applied at render; format v2; Procreate/ABR deferred.
- [ ] **Step 2:** `pnpm test`, `pnpm check`, `pnpm test:e2e`, `cargo test --workspace`: all pass.
- [ ] **Step 3:** Run a native Windows check over CDP: draw with each default brush, then screenshot and compare. Do the same on the emulator AVD `strata36`. Draw 2,000 airbrush strokes and confirm the frame time stays under 16 ms while panning. Low-end check: throttle the CPU 4× through CDP `Emulation.setCPUThrottlingRate`, then measure the CPU time per pointer event (must be < 1 ms) and the heap plus GPU buffer bytes for 10k pen strokes (must be ≤ 100 MB).
- [ ] **Step 4:** `graphify update .`, CHANGELOG `## 0.4.0`, commit, `git tag v0.4.0`. **Ask the owner before pushing.**
- [ ] **Step 5:** Summary under 10 lines; update memory `strata-build-progress`.
