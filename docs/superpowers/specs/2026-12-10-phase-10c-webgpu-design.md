# Phase 10c: WebGPU renderer (v0.10.2)

## Goal

Add a WebGPU drawing backend next to WebGL2, behind a setting **Renderer: Auto / WebGPU / WebGL2**
(Display section). Weak devices and webviews without WebGPU keep WebGL2. Nothing a user draws looks
different between the two.

## Owner picks

- **Shared GPU layer.** `renderer.ts` keeps all renderer logic (layer cache, progressive rebuilds,
  dirty rects, overview, selection picture, level of detail). The GL calls move behind a small `Gpu`
  interface with two implementations. Bugs get fixed once.
- **Auto = WebGPU if the self-test passes.** Real (not fallback/software) adapter, device created,
  and a startup pixel self-test matches WebGL2. Otherwise WebGL2. Device loss falls back to WebGL2.

## Structure

```
app/src/lib/ink/gpu/
  types.ts      Gpu interface, Target/Tex/Buf handles, Blend, PipelineId
  layout.ts     uniform layouts per pipeline + std140 packer (shared by both backends)
  glsl.ts       GLSL ES 3.0 shaders (moved out of renderer.ts, uniforms become one std140 block)
  wgsl.ts       WGSL versions of the same 7 pipelines
  webgl2.ts     WebGl2Gpu
  webgpu.ts     WebGpuGpu
  pick.ts       prepareGpu(pref), gpuFor(canvas), self-test, cached verdict
```

### The `Gpu` interface

```ts
type PipelineId = "stamp" | "capsule" | "composite" | "blit" | "page" | "mark" | "quad";
interface Draw {
  dst: Target | null;            // null = the canvas
  pipeline: PipelineId;
  blend: Blend | null;           // { op: "add" | "max", src, dst } using blendFor's factor names
  scissor: Box | null;           // device px, top-left origin [x0, y0, x1, y1]
  uniforms: Float32Array;        // packed by layout.ts
  textures: (Tex | Target | null)[];
  vertices: number;              // 3 (full screen), 4 (strip)
  instances?: { buf: Buf; count: number; stride: number; next: number }; // stamp/capsule attributes
}
interface Gpu {
  readonly kind: "webgl2" | "webgpu";
  readonly desynchronized: boolean;
  resize(w: number, h: number): void;
  target(w: number, h: number, linear: boolean): Target;
  image(src: TexImageSource, o: { repeat?: boolean }): Tex;   // mipmapped, straight alpha
  pixels(w: number, h: number, rgba: Uint8Array, o: { repeat?: boolean }): Tex;
  vertices(data: Float32Array, stream?: boolean): Buf;
  clear(dst: Target | null, rgba: number[], scissor: Box | null): void;
  draw(d: Draw): void;
  flush(): void;
  free(h: Target | Tex | Buf): void;
  onLost?: (recoverable: boolean) => void;
}
```

- **Uniforms**: one std140 block per pipeline in GLSL and the matching WGSL struct. std140 and
  WGSL uniform layout agree for the types used (f32, vec2/3/4, mat3 as 3 x vec4), so one
  `Float32Array` serves both. `layout.ts` is the single source of field order.
- **Orientation**: callers speak top-left device pixels. WebGL2 converts scissor boxes; GL and WGSL
  blit shaders each sample their own target orientation.
- **WebGPU uniforms** go into a ring buffer (256-byte slots, dynamic offsets). `queue.writeBuffer`
  lands before the encoder runs, so each draw in one submission needs its own slot; a full ring
  submits and starts over. `flush()` submits.
- **WebGPU passes**: a draw opens a render pass on its destination unless the previous pass has the
  same destination and can continue. Scratch is cleared with `loadOp: "clear"` (whole target; fast
  clears are near free; measured in task 7, a scissored clear quad is the fallback).
- **Exports** (`export/raster.ts`) and thumbnails stay on WebGL2: offscreen, deterministic readback.

## Choosing a backend (`pick.ts`)

- `prepareGpu(pref)` is awaited once before the first `InkEngine` (Workspace `onMount`). It shares one
  `GPUDevice` app-wide (main canvas, brush scratch pad).
- Auto: `navigator.gpu` → `requestAdapter({ powerPreference: "high-performance" })`; reject a fallback
  adapter; `requestDevice`; then the self-test: a fixed 64x64 scene (ruled page, stamp stroke with
  grain, capsule stroke, multiply highlighter, translucent group) drawn by both backends, compared
  per channel (tolerance 3, at least 99% of pixels). Verdict cached in localStorage by adapter info
  plus app version, so it runs once per GPU and release.
- WebGPU (explicit): skip the self-test; if no device, use WebGL2 and say so in Settings.
- **Latency gate**: WebGPU canvases have no `desynchronized` mode, so live ink may show a frame later.
  Task 7 measures it with `measure-latency.mjs`. If WebGPU adds a frame or more, Auto prefers WebGL2
  wherever WebGL2 gets a desynchronized context. That ruling goes in the ledger.

## Device loss

- WebGL2: unchanged (`webglcontextrestored` → `init`).
- WebGPU: `device.lost` → request a new device once and re-create resources (same path as GL
  restore). If that fails, mark WebGPU bad for the session and recreate the engine on a fresh
  canvas with WebGL2 (a canvas can't switch context types). Workspace keys the canvas on a backend
  epoch for this; the open note, view and tool stay.

## Setting

Display: `Renderer: Auto / WebGPU / WebGL2`, with a status line ("Using WebGPU (adapter)" or "Using
WebGL2: WebGPU not available"). A change applies at once through the same engine recreate. Pref key
`renderer`, default `"auto"`.

## Testing

- Unit: std140 packer offsets; pick logic with a mocked `navigator.gpu` (no gpu, fallback adapter,
  device fails, self-test fails, cached verdict, version bump re-tests).
- Refactor guard (task 1): golden screenshots of a fixed scene from today's renderer, compared
  after the WebGL2 move, before any WebGPU code.
- Native `app/scripts/check-phase10c.mjs` over CDP: both backends draw every default brush, page
  templates, objects, translucent layer, selection drag, dark page; pixel diff within tolerance;
  simulated device loss (`device.destroy()`) falls back and keeps the note open.
- Perf: `perf-10k.mjs` on both backends. Gate: WebGPU pan p95 no worse than WebGL2 + 10%, else Auto
  picks WebGL2 (ruling in ledger).
- Android emulator: expect no WebGPU, confirm the fallback.

## Out of scope

Compute-shader stroke rendering, WebGPU exports, multi-sample anti-aliasing.
