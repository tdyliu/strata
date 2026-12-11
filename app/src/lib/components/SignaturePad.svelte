<script lang="ts">
  import { LEGACY } from "$lib/brush/defaults";
  import { origin } from "$lib/doc/paper";
  import { loadSignatures, removeSignature, saveSignature, signatureStrokes, MAX_SIGNATURES, type SigStroke, type Signature } from "$lib/doc/signatures.svelte";
  import { toWorld } from "$lib/ink/camera";
  import type { InkEngine } from "$lib/ink/engine";
  import { DEFAULT_PRESSURE } from "$lib/ink/pressure";
  import { POINT_STRIDE } from "$lib/ink/stroke";

  let { engine, color, onclose }: { engine: InkEngine; color: string; onclose: () => void } = $props();

  let dialog: HTMLDialogElement;
  let pad: HTMLCanvasElement;
  let saved: Signature[] = $state(loadSignatures());
  let strokes: SigStroke[] = $state([]);
  let live: SigStroke | null = null;
  let t0 = 0;

  $effect(() => dialog.showModal());

  /** Placed signatures start at most this wide (world units; a page is about 800). */
  const PLACE_W = 240;

  function place(sig: Signature) {
    const page = engine.state.page;
    const pg = engine.pages[page];
    if (!pg) return;
    const r = engine.canvas.getBoundingClientRect();
    const [cx, cy] = toWorld(engine.view, r.width / 2, r.height / 2);
    const [ox, oy] = origin(pg.rect);
    const k = Math.min(1, PLACE_W / Math.max(1, sig.w));
    const at: [number, number] = [cx - ox - (sig.w * k) / 2, cy - oy - (sig.h * k) / 2];
    const ids = engine.doc.addStrokes(page, signatureStrokes(sig, at, k));
    engine.set({ tool: "lasso" });
    engine.select({ page, ids });
    onclose();
  }

  function paint() {
    const ctx = pad.getContext("2d")!;
    const dpr = devicePixelRatio || 1;
    pad.width = pad.clientWidth * dpr;
    pad.height = pad.clientHeight * dpr;
    ctx.scale(dpr, dpr);
    ctx.lineCap = ctx.lineJoin = "round";
    for (const s of live ? [...strokes, live] : strokes) drawStroke(ctx, s, 1);
  }

  function drawStroke(ctx: CanvasRenderingContext2D, s: SigStroke, k: number) {
    ctx.strokeStyle = s.color;
    const p = s.points;
    for (let i = POINT_STRIDE; i < p.length; i += POINT_STRIDE) {
      ctx.lineWidth = s.size * k * (0.4 + p[i + 2]);
      ctx.beginPath();
      ctx.moveTo(p[i - POINT_STRIDE] * k, p[i - POINT_STRIDE + 1] * k);
      ctx.lineTo(p[i] * k, p[i + 1] * k);
      ctx.stroke();
    }
  }

  function point(e: PointerEvent): number[] {
    const r = pad.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top, e.pressure || 0.5, 0, 0, e.timeStamp - t0];
  }

  function down(e: PointerEvent) {
    pad.setPointerCapture(e.pointerId);
    t0 = e.timeStamp;
    live = { def: LEGACY.pen, color, size: 3, pressure: DEFAULT_PRESSURE, points: point(e) };
  }
  function move(e: PointerEvent) {
    if (!live) return;
    const all = e.getCoalescedEvents?.() ?? [];
    for (const c of all.length ? all : [e]) live.points.push(...point(c));
    paint();
  }
  function up() {
    if (live && live.points.length > POINT_STRIDE) strokes = [...strokes, live];
    live = null;
    paint();
  }

  function save() {
    const sig = saveSignature($state.snapshot(strokes) as SigStroke[]);
    saved = loadSignatures();
    strokes = [];
    paint();
    place(sig);
  }

  function preview(node: HTMLCanvasElement, sig: Signature) {
    const ctx = node.getContext("2d")!;
    const k = Math.min(node.width / Math.max(1, sig.w + 8), node.height / Math.max(1, sig.h + 8));
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.translate(4 * k, 4 * k);
    for (const s of signatureStrokes(sig, [0, 0])) drawStroke(ctx, { ...s, points: Array.from(s.points) }, k);
  }
</script>

<dialog bind:this={dialog} aria-labelledby="sig-title" oncancel={(e) => (e.preventDefault(), onclose())}>
  <h2 id="sig-title">Signature</h2>
  {#if saved.length}
    <p class="hint">Tap one to place it on this page. You can then move and resize it.</p>
    <ul class="saved">
      {#each saved as sig (sig.id)}
        <li>
          <button class="sig" aria-label="Place this signature" onclick={() => place(sig)}>
            <canvas width="200" height="72" use:preview={sig} aria-hidden="true"></canvas>
          </button>
          <button
            class="remove"
            aria-label="Delete this signature"
            onclick={() => {
              removeSignature(sig.id);
              saved = loadSignatures();
            }}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <p class="hint">{saved.length ? "Or sign below for a new one." : "Sign below. It's saved on this device for next time."}</p>
  <canvas class="pad" bind:this={pad} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} aria-label="Signature pad"></canvas>
  <div class="actions">
    <button
      class="quiet"
      disabled={!strokes.length}
      onclick={() => {
        strokes = [];
        paint();
      }}>Clear</button
    >
    <span class="spacer"></span>
    <button class="quiet" onclick={onclose}>Cancel</button>
    <button class="primary" disabled={!strokes.length} onclick={save} title={saved.length >= MAX_SIGNATURES ? `Keeps the newest ${MAX_SIGNATURES}` : undefined}>Save and place</button>
  </div>
</dialog>

<style>
  dialog {
    width: min(560px, calc(var(--vw, 100vw) - 32px));
    padding: 20px;
    border: 1px solid var(--rule);
    border-radius: 16px;
    background: var(--paper);
    color: var(--graphite);
    box-shadow: var(--shadow);
  }
  dialog::backdrop {
    background: rgb(var(--shade-rgb) / 0.25);
  }
  h2 {
    margin: 0 0 4px;
    font-size: 19px;
    font-weight: 600;
  }
  .hint {
    margin: 8px 0;
    color: var(--slate);
  }
  .saved {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .saved li {
    position: relative;
  }
  .sig {
    padding: 4px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--surface);
    cursor: pointer;
  }
  .sig canvas {
    display: block;
    width: 150px;
    height: 54px;
  }
  .remove {
    position: absolute;
    top: -10px;
    right: -10px;
    width: 32px;
    height: 32px;
    display: grid;
    place-items: center;
    border: 1px solid var(--rule);
    border-radius: 50%;
    background: var(--paper);
    color: var(--slate);
    cursor: pointer;
  }
  .remove path {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
  }
  .pad {
    display: block;
    width: 100%;
    height: 180px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--surface) linear-gradient(transparent calc(100% - 44px), var(--rule) calc(100% - 44px), var(--rule) calc(100% - 43px), transparent calc(100% - 43px));
    touch-action: none;
    cursor: crosshair;
  }
  .actions {
    display: flex;
    gap: 8px;
    margin-top: 12px;
  }
  .spacer {
    flex: 1;
  }
  .quiet,
  .primary {
    min-height: 44px;
    padding: 0 16px;
    border-radius: 12px;
    font: inherit;
    cursor: pointer;
  }
  .quiet {
    border: 1px solid var(--rule);
    background: transparent;
    color: inherit;
  }
  .primary {
    border: 0;
    background: var(--strata);
    color: var(--on-strata);
    font-weight: 600;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  button:focus-visible,
  .pad:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
