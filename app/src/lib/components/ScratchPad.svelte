<script lang="ts">
  import type { BrushDef } from "$lib/brush/def";
  import { LEGACY_SETUP } from "$lib/doc/paper";
  import { NoteDoc, useBrush } from "$lib/doc/note";
  import { InkEngine } from "$lib/ink/engine";
  import type { PressureSpec } from "$lib/ink/pressure";

  let { def, color, pressure }: { def: BrushDef; color: string; pressure: PressureSpec } = $props();

  let canvas: HTMLCanvasElement;
  let engine: InkEngine | null = $state(null);
  let doc = blank();

  /** A throwaway infinite page: nothing drawn here is saved. */
  function blank() {
    const d = NoteDoc.create();
    d.setSetup({ ...LEGACY_SETUP, color: "#FFFFFF" });
    return d;
  }

  $effect(() => {
    const e = new InkEngine(canvas, () => {}, false);
    e.load(doc);
    engine = e;
    Object.assign(window, { __strataScratch: e }); // smoke test
    return () => {
      e.destroy();
      engine = null;
    };
  });

  // Every edit re-emits the strokes from their stored points, the same path a restyled note uses.
  $effect(() => {
    const d = $state.snapshot(def) as BrushDef;
    if (!engine) return;
    engine.set({ brush: d, size: d.size.default, color, pressure });
    const ids = doc.strokes(0).map((m) => String(m.get("id")));
    if (ids.length) doc.restyle(0, ids, { brush: useBrush(doc.ydoc, d), size: d.size.default, color });
  });

  function clear() {
    doc = blank();
    engine?.load(doc);
  }
</script>

<div class="pad">
  <canvas bind:this={canvas} data-testid="scratch" aria-label="Scratch pad: try the brush here"></canvas>
  <button onclick={clear}>Clear</button>
</div>

<style>
  .pad {
    position: relative;
    height: 132px;
    border-radius: 12px;
    overflow: hidden;
    background: #fff;
    border: 1px solid var(--rule);
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
  }
  button {
    position: absolute;
    right: 6px;
    bottom: 6px;
    min-height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    font: inherit;
    font-size: 13px;
    color: inherit;
    background: var(--film);
    cursor: pointer;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
