# Phase 10c: WebGPU renderer — plan

Spec: `docs/superpowers/specs/2026-12-10-phase-10c-webgpu-design.md`. Native execution, inline.
Ledger: `.superpowers/sdd/2026-12-10-phase-10c-webgpu/progress.md`.

1. **Golden images.** Script `app/scripts/golden-10c.mjs`: in the dev app over CDP, open a fixed
   scene (every default brush, ruled/grid/dot pages, image object, translucent layer, dark page,
   highlighter) and save native screenshots to `.superpowers/sdd/.../golden/`. Run on current main.
2. **Gpu interface + layout packer.** `ink/gpu/types.ts`, `ink/gpu/layout.ts` (+ tests: std140 offsets
   for every pipeline).
3. **WebGL2 backend + renderer refactor.** Move shaders to `ink/gpu/glsl.ts` with std140 blocks;
   `WebGl2Gpu`; `Renderer` takes a `Gpu` and keeps all logic. `raster.ts` uses `new Renderer(webgl2Gpu(canvas))`.
   Gate: golden images match (tolerance 1), all tests green, perf-10k pan p95 unchanged.
4. **WGSL shaders + WebGpuGpu.** Ring-buffer uniforms, pass reuse, texture upload (mipmaps by blit
   pass), canvas context present, device-loss hook.
5. **pick.ts + setting.** `prepareGpu`, self-test, cached verdict, explicit modes; pref `renderer`;
   Settings row and status; Workspace awaits `prepareGpu`, keys canvas on backend epoch, recreates
   engine on change or loss. Unit tests for pick logic.
6. **Native check** `app/scripts/check-phase10c.mjs`: both backends vs golden; device loss fallback.
7. **Measure.** perf-10k on both backends, measure-latency on both; apply the perf and latency gates
   in `pick.ts`; record rulings. Android emulator fallback check.
8. **Docs + release prep.** ARCHITECTURE "Renderer backends", DECISIONS entry, CHANGELOG 0.10.2,
   version bump; `graphify update .`; self-review; merge to main, tag v0.10.2 locally (ask before push).
