<script lang="ts">
  import { untrack } from "svelte";
  import { readBg } from "$lib/doc/background";
  import { addMark, deleteMark, readMarks } from "$lib/doc/marks";
  import { origin } from "$lib/doc/paper";
  import { toScreen, toWorld } from "$lib/ink/camera";
  import type { EngineState, InkEngine } from "$lib/ink/engine";
  import { pdfDoc } from "$lib/pdf/bg";
  import { pdfjs, PT } from "$lib/pdf/pdfjs";
  import { selectionQuads } from "$lib/pdf/text";

  let { engine, s }: { engine: InkEngine; s: EngineState } = $props();

  let host: HTMLDivElement | undefined = $state();
  /** Where the action bar sits, and what it acts on. */
  let bar: { x: number; y: number; text: string } | { x: number; y: number; mark: string } | null = $state(null);

  /** The current page, when the text tool is on and it shows a PDF page. */
  const target = () => {
    const pg = engine.pages[s.page];
    const bg = pg && readBg(pg.y);
    return bg?.kind === "pdf" ? { i: s.page, bg, rotate: Number(pg.y.get("rotate")) || 0, rect: pg.rect } : null;
  };
  // A primitive key, so panning (a new `s` every frame) doesn't rebuild the text layer.
  const key = $derived.by(() => {
    void s.pages;
    if (s.tool !== "text") return "";
    const t = target();
    return t ? `${t.i}:${t.bg.asset}:${t.bg.index}:${t.rotate}` : "";
  });

  /** Page-local world units to screen: the overlay rides the view like the canvas does. */
  const transform = $derived.by(() => {
    void key;
    const t = key && target();
    if (!t) return "";
    const r = engine.canvas.getBoundingClientRect();
    const [x, y] = toScreen(s.view, ...origin(t.rect));
    const c = Math.cos(s.view.angle) * s.view.scale;
    const n = Math.sin(s.view.angle) * s.view.scale;
    return `matrix(${c}, ${n}, ${-n}, ${c}, ${x + r.left}, ${y + r.top})`;
  });

  $effect(() => {
    if (!key || !host) return;
    const t = untrack(target)!;
    const el = host;
    let alive = true;
    let layer: { cancel(): void } | null = null;
    void (async () => {
      const [{ TextLayer }, pdf] = await Promise.all([pdfjs(), pdfDoc(t.bg.asset)]);
      const page = await pdf.getPage(t.bg.index + 1);
      if (!alive) return;
      const tl = new TextLayer({ textContentSource: page.streamTextContent(), container: el, viewport: page.getViewport({ scale: PT, rotation: t.rotate }) });
      layer = tl;
      await tl.render().catch(() => {});
    })();
    return () => {
      alive = false;
      layer?.cancel();
      el.replaceChildren();
      bar = null;
    };
  });

  function toLocal(x: number, y: number): [number, number] {
    const r = engine.canvas.getBoundingClientRect();
    const [wx, wy] = toWorld(s.view, x - r.left, y - r.top);
    const [ox, oy] = origin(target()!.rect);
    return [wx - ox, wy - oy];
  }

  function onSelection() {
    const sel = getSelection();
    if (!host || !sel || sel.isCollapsed || !host.contains(sel.anchorNode)) {
      if (bar && "text" in bar) bar = null;
      return;
    }
    const box = sel.getRangeAt(0).getBoundingClientRect();
    bar = { x: box.left + box.width / 2, y: box.top, text: sel.toString() };
  }

  /** A tap (no selection) on a highlight offers Delete. */
  function onUp(e: PointerEvent) {
    if (!getSelection()?.isCollapsed) return;
    const t = target();
    if (!t) return;
    const [x, y] = toLocal(e.clientX, e.clientY);
    const hit = readMarks(engine.doc.pages.get(t.i)).find((m) => {
      for (let k = 0; k + 7 < m.quads.length; k += 8) {
        const q = m.quads.slice(k, k + 8);
        const xs = [q[0], q[2], q[4], q[6]];
        const ys = [q[1], q[3], q[5], q[7]];
        if (x >= Math.min(...xs) && x <= Math.max(...xs) && y >= Math.min(...ys) && y <= Math.max(...ys)) return true;
      }
      return false;
    });
    bar = hit ? { x: e.clientX, y: e.clientY - 8, mark: hit.id } : null;
  }

  function highlight(text: string) {
    const sel = getSelection();
    const t = target();
    if (!sel?.rangeCount || !t) return;
    const quads = selectionQuads(sel.getRangeAt(0).getClientRects(), toLocal);
    if (quads.length) addMark(engine.doc, t.i, { quads, color: s.color, text });
    sel.removeAllRanges();
    bar = null;
  }

  function copy(text: string) {
    void navigator.clipboard?.writeText(text);
    getSelection()?.removeAllRanges();
    bar = null;
  }

  /** Wheel zoom and scroll still reach the canvas over the page. */
  function forwardWheel(e: WheelEvent) {
    e.preventDefault();
    engine.canvas.dispatchEvent(new WheelEvent("wheel", e));
  }
</script>

<svelte:document onselectionchange={onSelection} />

{#if key}
  <div bind:this={host} class="textLayer" style:transform role="presentation" style="--total-scale-factor: {PT}" onpointerup={onUp} onwheel={forwardWheel}></div>
{/if}

{#if bar}
  <div class="bar" role="toolbar" aria-label="Text" style:left="{Math.min(innerWidth - 120, Math.max(120, bar.x))}px" style:top="{Math.max(8, bar.y - 60)}px">
    {#if "text" in bar}
      {@const text = bar.text}
      <button onclick={() => copy(text)}>Copy</button>
      <button onclick={() => highlight(text)}><span class="swatch" style:--ink={s.color}></span>Highlight</button>
    {:else}
      {@const id = bar.mark}
      <button
        class="danger"
        onclick={() => {
          deleteMark(engine.doc, s.page, id);
          bar = null;
        }}>Delete highlight</button
      >
    {/if}
  </div>
{/if}

<style>
  /* The parts of pdf.js's text layer CSS we use: transparent, selectable spans over the page. */
  .textLayer {
    position: fixed;
    left: 0;
    top: 0;
    z-index: 1;
    overflow: clip;
    line-height: 1;
    text-align: initial;
    transform-origin: 0 0;
    text-size-adjust: none;
    forced-color-adjust: none;
    --min-font-size: 1;
    --scale-round-x: 1px; /* pdf.js sizes the layer with round(..., these) */
    --scale-round-y: 1px;
    --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
    --min-font-size-inv: calc(1 / var(--min-font-size));
  }
  .textLayer :global(:is(span, br)) {
    color: transparent;
    position: absolute;
    white-space: pre;
    cursor: text;
    transform-origin: 0% 0%;
    user-select: text;
  }
  .textLayer :global(> :not(.markedContent)),
  .textLayer :global(.markedContent span:not(.markedContent)) {
    z-index: 1;
    --font-height: 0;
    font-size: calc(var(--text-scale-factor) * var(--font-height));
    --scale-x: 1;
    --rotate: 0deg;
    transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
  }
  .textLayer :global(.markedContent) {
    display: contents;
  }
  .textLayer :global(::selection) {
    background: rgb(var(--strata-rgb) / 0.3);
    color: transparent;
  }
  .textLayer :global(.endOfContent) {
    display: block;
    position: absolute;
    inset: 100% 0 0;
    z-index: 0;
    cursor: default;
    user-select: none;
  }
  .bar {
    position: fixed;
    z-index: 3;
    transform: translateX(-50%);
    display: flex;
    gap: 4px;
    padding: 4px;
    border-radius: 22px;
    background: var(--film);
    backdrop-filter: blur(12px);
    box-shadow: var(--shadow);
  }
  .bar button {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 18px;
    background: transparent;
    color: var(--graphite);
    font: inherit;
    cursor: pointer;
  }
  .bar button:hover {
    background: color-mix(in srgb, var(--surface) 60%, transparent);
  }
  .bar button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: -2px;
  }
  .swatch {
    width: 14px;
    height: 14px;
    border-radius: 3px;
    background: var(--ink);
    opacity: 0.6;
  }
  .danger {
    color: var(--danger) !important;
  }
</style>
