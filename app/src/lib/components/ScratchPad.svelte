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

  // Every edit re-emits the strokes from their stored points onto a fresh page, so slider
  // ticks don't pile up history (the doc keeps everything it ever held).
  $effect(() => {
    const d = $state.snapshot(def) as BrushDef;
    if (!engine) return;
    engine.set({ brush: d, size: d.size.default, color, pressure });
    const old = doc.strokes(0).toArray();
    if (!old.length) return;
    const fresh = blank();
    const key = useBrush(fresh.ydoc, d);
    fresh.strokes(0).push(
      old.map((m) => {
        const c = m.clone();
        c.set("brush", key);
        c.set("size", d.size.default);
        c.set("color", color);
        return c;
      }),
    );
    fresh.undo.clear();
    const prev = doc;
    doc = fresh;
    engine.load(doc);
    prev.destroy();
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
    background: var(--surface);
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
