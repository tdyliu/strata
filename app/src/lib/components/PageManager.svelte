<script lang="ts">
  import { uiZoom } from "./zoom";
  import { onDestroy, untrack } from "svelte";
  import type { InkEngine } from "$lib/ink/engine";
  import type { NoteDoc } from "$lib/doc/note";
  import { DEFAULT_ARRANGE, PAPER_COLORS, PAPER_LABELS, pageSize, type Arrange, type PaperKind, type Setup } from "$lib/doc/paper";
  import { TILE, isFlippable, textureTile, textures } from "$lib/doc/textures";
  import { readBg } from "$lib/doc/background";
  import { theme } from "$lib/theme/apply.svelte";
  import PageStyle from "./PageStyle.svelte";
  import { drawPage, pageThumb } from "$lib/doc/thumbs";
  import type { LibNote } from "$lib/doc/io";
  import type { Tabs } from "$lib/doc/tabs.svelte";

  let {
    engine,
    tabs,
    notes,
    onclose,
    onexport,
    onhistory,
    darkPages = true,
    ondarkpages,
    arrange = DEFAULT_ARRANGE,
    onarrange,
  }: {
    engine: InkEngine;
    tabs: Tabs;
    /** Library notes, as targets for "Move to note". */
    notes: LibNote[];
    onclose: () => void;
    /** Export the given pages. */
    onexport?: (pages: number[]) => void;
    /** Open revision history; undefined when the note has none. */
    onhistory?: () => void;
    /** "Adjust for dark theme" (a global pref, mirrored in Settings). */
    darkPages?: boolean;
    ondarkpages?: (on: boolean) => void;
    /** How pages are laid out on this device. */
    arrange?: Arrange;
    onarrange?: (a: Arrange) => void;
  } = $props();

  /** Draws a texture's tile, scaled down, into a swatch's canvas. */
  function tile(c: HTMLCanvasElement, id: string) {
    const ctx = c.getContext("2d");
    if (ctx) ctx.drawImage(textureTile(id) as CanvasImageSource, 0, 0, TILE / 4, TILE / 4, 0, 0, c.width, c.height);
  }

  // The sheet is re-created per tab ({#key} in +page), so it reads its note once.
  const doc: NoteDoc = untrack(() => engine.doc);
  let rev = $state(0);
  let setup: Setup = $state(doc.setup);
  let ids: string[] = $state(doc.pageIds);
  let thumbs: Record<string, string> = $state({});
  let selected: number[] = $state([]);
  let current = $state(untrack(() => engine.state.page));
  let moving = $state(false);
  let tab: "pages" | "setup" = $state("pages");
  let drag: { from: number; to: number; x: number; y: number } | null = $state(null);
  let grid: HTMLUListElement | undefined = $state();

  const paged = $derived(setup.paper !== "infinite" && setup.paper !== "endless");
  const MM = 96 / 25.4;

  // Re-read the doc and refresh thumbnails after any edit, at most once per frame.
  let raf = 0;
  const onChange = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      setup = doc.setup;
      ids = doc.pageIds;
      selected = selected.filter((i) => i < ids.length);
      rev++;
      refreshThumbs();
    });
  };
  doc.pages.observeDeep(onChange);
  doc.setupMap.observe(onChange);
  onDestroy(() => {
    doc.pages.unobserveDeep(onChange);
    doc.setupMap.unobserve(onChange);
    cancelAnimationFrame(raf);
    Object.values(thumbs).forEach(URL.revokeObjectURL);
  });

  /** Pages whose thumbnail shows flipped in dark theme ("None" paper, nothing under the ink). */
  let flips = $state(new Set<string>());
  const flipping = $derived(darkPages && theme.dark);

  async function refreshThumbs() {
    const s = doc.setup;
    const f = new Set<string>();
    for (const page of doc.pages.toArray()) if (isFlippable(s.color, s.texture) && !readBg(page)) f.add(String(page.get("id")));
    flips = f;
    for (const page of doc.pages.toArray()) {
      const id = String(page.get("id"));
      const png = await pageThumb(page, s); // cached per page until it changes
      const url = URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
      if (thumbs[id]) URL.revokeObjectURL(thumbs[id]);
      thumbs[id] = url;
    }
  }
  refreshThumbs();

  function go(i: number) {
    engine.goToPage(i);
    onclose();
  }

  function toggle(i: number) {
    selected = selected.includes(i) ? selected.filter((x) => x !== i) : [...selected, i].sort((a, b) => a - b);
  }

  /** Pages an action applies to: the selection, or the current page. */
  const targets = $derived(selected.length ? selected : [current]);

  function add() {
    const at = Math.max(...targets) + 1;
    doc.addPage(at);
    current = at;
    selected = [];
  }

  function duplicate() {
    // From the back, so earlier indices stay valid.
    [...targets].sort((a, b) => b - a).forEach((i) => doc.duplicatePage(i));
    selected = [];
  }

  function remove() {
    doc.deletePages(targets);
    selected = [];
    current = Math.min(current, doc.pages.length - 1);
  }

  async function moveTo(path: string) {
    moving = false;
    const pages = doc.exportPages(targets);
    if (await tabs.appendPages(path, pages, tabs.active?.files)) remove();
  }

  // ---- drag to reorder: a mouse drags at once; touch and pen hold for 300 ms first ----
  let hold = 0;
  let start: { id: number; i: number; x: number; y: number; type: string } | null = null;
  function down(e: PointerEvent, i: number) {
    if (e.button !== 0 || !paged) return;
    start = { id: e.pointerId, i, x: e.clientX, y: e.clientY, type: e.pointerType };
    if (e.pointerType !== "mouse") hold = window.setTimeout(() => begin(e), 300);
  }
  function begin(e: PointerEvent) {
    if (!start) return;
    drag = { from: start.i, to: start.i, x: e.clientX, y: e.clientY };
    (e.target as Element).setPointerCapture?.(start.id);
  }
  function move(e: PointerEvent) {
    if (!start || e.pointerId !== start.id) return;
    if (!drag) {
      if (start.type === "mouse" && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) begin(e);
      else if (start.type !== "mouse" && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) {
        clearTimeout(hold); // moved before the hold: it's a scroll
        start = null;
      }
      return;
    }
    e.preventDefault();
    drag.x = e.clientX;
    drag.y = e.clientY;
    const cards = [...(grid?.querySelectorAll<HTMLElement>("[data-page]") ?? [])];
    let best = drag.to;
    let dist = Infinity;
    cards.forEach((c, k) => {
      const r = c.getBoundingClientRect();
      const d = Math.hypot(r.x + r.width / 2 - e.clientX, r.y + r.height / 2 - e.clientY);
      if (d < dist) [best, dist] = [k, d];
    });
    drag.to = best;
  }
  function up(e: PointerEvent) {
    clearTimeout(hold);
    if (drag && start && e.pointerId === start.id) {
      if (drag.to !== drag.from) {
        doc.movePage(drag.from, drag.to);
        current = drag.to;
        selected = [];
      }
      suppress = true;
    }
    drag = null;
    start = null;
  }
  let suppress = false;
  function click(i: number) {
    if (suppress) return void (suppress = false);
    if (selected.length) toggle(i);
    else go(i);
  }

  function key(e: KeyboardEvent, i: number) {
    if (!e.altKey || !paged) return;
    const to = e.key === "ArrowLeft" || e.key === "ArrowUp" ? i - 1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? i + 1 : -2;
    if (to < 0 || to >= ids.length) return;
    e.preventDefault();
    doc.movePage(i, to);
    requestAnimationFrame(() => grid?.querySelectorAll<HTMLElement>("[data-page] .thumb")[to]?.focus());
  }

  // ---- setup ----
  let convertNote = $state("");
  function convert() {
    convertNote = "";
    if (setup.paper === "infinite") doc.toPages();
    else {
      const r = doc.toCanvas();
      if (!r.ok) return void (convertNote = r.reason);
    }
    requestAnimationFrame(() => engine.setView(engine.fitView(0)));
  }

  function setPaper(paper: PaperKind) {
    doc.setSetup({ paper });
    requestAnimationFrame(() => engine.setView(engine.fitView(Math.min(current, doc.pages.length - 1))));
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    if (moving) moving = false;
    else onclose();
  }}
/>

<div class="wrap" role="presentation" onclick={(e) => e.target === e.currentTarget && onclose()}>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Pages">
    <header>
      <nav aria-label="Page views">
        <button aria-pressed={tab === "pages"} onclick={() => (tab = "pages")}>Pages</button>
        <button aria-pressed={tab === "setup"} onclick={() => (tab = "setup")}>Page setup</button>
      </nav>
      <button class="icon" aria-label="Close pages" onclick={onclose}>
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
    </header>

    {#if tab === "pages"}
      <p class="hint">
        {#if paged}Tap a page to go to it. Drag to reorder, or hold Alt and use the arrow keys.{:else}{PAPER_LABELS[setup.paper]} notes have one page. Choose a page size in Page setup to add more.{/if}
      </p>
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <ul class="pages" bind:this={grid} onpointermove={move} onpointerup={up} onpointercancel={up}>
        {#each ids as id, i (id)}
          <li
            data-page
            class:current={i === current}
            class:dragging={drag?.from === i}
            class:drop-before={drag && drag.to === i && drag.to < drag.from}
            class:drop-after={drag && drag.to === i && drag.to > drag.from}
          >
            <button
              class="thumb"
              aria-label="Page {i + 1}{i === current ? ', current' : ''}"
              aria-pressed={selected.length ? selected.includes(i) : undefined}
              onpointerdown={(e) => down(e, i)}
              onclick={() => click(i)}
              onkeydown={(e) => key(e, i)}
              oncontextmenu={(e) => (e.preventDefault(), toggle(i))}
            >
              {#if thumbs[id]}<img src={thumbs[id]} alt="" draggable="false" class:flip={flipping && flips.has(id)} />{/if}
            </button>
            <span class="num">{i + 1}</span>
            <button class="check" aria-label="Select page {i + 1}" aria-pressed={selected.includes(i)} onclick={() => toggle(i)}>
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="m6 12 4 4 8-8" /></svg>
            </button>
          </li>
        {/each}
      </ul>
      <footer>
        <span class="count">{selected.length ? `${selected.length} selected` : `Page ${current + 1} of ${ids.length}`}</span>
        <button class="quiet" disabled={!paged} onclick={add}>Add page</button>
        <button class="quiet" disabled={!paged} onclick={duplicate}>Duplicate</button>
        <button class="quiet" disabled={!paged} title="Rotate left" aria-label="Rotate left" onclick={() => doc.rotatePages(targets, -1)}>⟲</button>
        <button class="quiet" disabled={!paged} title="Rotate right" aria-label="Rotate right" onclick={() => doc.rotatePages(targets, 1)}>⟳</button>
        <button class="quiet" disabled={!paged || targets.length >= ids.length} onclick={() => (moving = true)}>Move to note…</button>
        {#if onexport}<button class="quiet" onclick={() => onexport(targets)}>Export…</button>{/if}
        <button class="quiet" disabled={!onhistory} title={onhistory ? "" : "No saved revisions yet"} onclick={() => onhistory?.()}>Revision history…</button>
        <button class="quiet danger" disabled={targets.length >= ids.length} onclick={remove}>Delete</button>
      </footer>
    {:else}
      <div class="setup">
        <fieldset>
          <legend>Paper</legend>
          <div class="seg">
            {#each Object.entries(PAPER_LABELS) as [id, label] (id)}
              {@const multi = (ids.length > 1 || doc.pages.toArray().some((p) => p.get("bg"))) && (id === "infinite" || id === "endless")}
              <button
                aria-pressed={setup.paper === id}
                disabled={multi}
                title={multi ? "Only for notes with one page and no PDF or image pages" : undefined}
                onclick={() => setPaper(id as PaperKind)}>{label}</button
              >
            {/each}
          </div>
          {#if setup.paper === "custom"}
            <div class="custom">
              <label>Width <input type="number" min="20" max="2000" value={Math.round(setup.w / MM)} onchange={(e) => doc.setSetup({ w: Math.max(20, +e.currentTarget.value) * MM })} /> mm</label>
              <label>Height <input type="number" min="20" max="2000" value={Math.round(setup.h / MM)} onchange={(e) => doc.setSetup({ h: Math.max(20, +e.currentTarget.value) * MM })} /> mm</label>
            </div>
          {/if}
          <div class="convert">
            <button class="quiet" onclick={convert}>{setup.paper === "infinite" ? "Convert to Pages" : "Convert to Canvas"}</button>
            {#if convertNote}<p class="note" role="status">{convertNote}</p>{/if}
          </div>
        </fieldset>
        {#if paged && onarrange}
          <fieldset>
            <legend>Page layout on this device</legend>
            <div class="seg">
              <button aria-pressed={arrange.flow === "vertical"} onclick={() => onarrange({ ...arrange, flow: "vertical" })}>Scroll down</button>
              <button aria-pressed={arrange.flow === "horizontal"} onclick={() => onarrange({ ...arrange, flow: "horizontal" })}>Scroll across</button>
            </div>
            <div class="seg">
              <button aria-pressed={arrange.spread === "single"} onclick={() => onarrange({ ...arrange, spread: "single" })}>One page</button>
              <button aria-pressed={arrange.spread === "double"} onclick={() => onarrange({ ...arrange, spread: "double" })}>Two pages</button>
              <button aria-pressed={arrange.spread === "book"} onclick={() => onarrange({ ...arrange, spread: "book" })}>Open book</button>
            </div>
          </fieldset>
        {/if}
        {#if paged}
          <fieldset>
            <legend>Orientation</legend>
            <div class="seg">
              <button aria-pressed={!setup.landscape} onclick={() => doc.setSetup({ landscape: false })}>Portrait</button>
              <button aria-pressed={setup.landscape} onclick={() => doc.setSetup({ landscape: true })}>Landscape</button>
            </div>
          </fieldset>
        {/if}
        <fieldset>
          <legend>Paper colour</legend>
          <div class="colors">
            {#each PAPER_COLORS as [hex, name] (hex)}
              <button class="swatch" class:none={name === "None"} style:--ink={hex} aria-label={name} title={name} aria-pressed={!setup.texture && setup.color === hex} onclick={() => doc.setSetup({ color: hex, texture: "" })}></button>
            {/each}
          </div>
          <div class="colors">
            {#each textures() as t (t.id)}
              <button class="swatch textured" aria-label={t.label} title={t.label} aria-pressed={setup.texture === t.id} onclick={() => doc.setSetup({ color: t.tint, texture: t.id })}
                ><canvas width="36" height="36" use:tile={t.id}></canvas></button
              >
            {/each}
          </div>
          {#if ondarkpages}
            <label class="option"><input type="checkbox" checked={darkPages} onchange={(e) => ondarkpages(e.currentTarget.checked)} />Adjust for dark theme</label>
            <p class="hint">In dark theme, None pages turn dark and their ink turns light. Other papers stay as they are.</p>
          {/if}
        </fieldset>
        <fieldset>
          <legend>Page style</legend>
          <PageStyle {doc} files={tabs.active?.files ?? new Map()} pages={targets} {rev} />
        </fieldset>
      </div>
    {/if}
  </div>

  {#if moving}
    <div class="picker" role="dialog" aria-modal="true" aria-labelledby="move-title">
      <h2 id="move-title">Move {targets.length === 1 ? "page" : `${targets.length} pages`} to</h2>
      <p class="hint">The pages go to the end of the note you pick.</p>
      <ul>
        {#each tabs.list.filter((t) => t.doc !== doc && t.path) as t (t.id)}
          <li><button onclick={() => moveTo(t.path!)}>{t.title} <span class="meta">open</span></button></li>
        {/each}
        {#each notes.filter((n) => !n.error && !tabs.list.some((t) => t.path === n.path)) as n (n.path)}
          <li><button onclick={() => moveTo(n.path)}>{n.title}</button></li>
        {/each}
      </ul>
      <div class="actions"><button class="quiet" onclick={() => (moving = false)}>Cancel</button></div>
    </div>
  {/if}

  {#if drag}
    <div class="ghost" style:left="{drag.x / uiZoom()}px" style:top="{drag.y / uiZoom()}px" aria-hidden="true">
      {#if thumbs[ids[drag.from]]}<img src={thumbs[ids[drag.from]]} alt="" />{/if}
    </div>
  {/if}
</div>

<style>
  .wrap {
    position: fixed;
    inset: 0;
    z-index: 5;
    display: grid;
    align-items: end;
    justify-items: center;
    background: rgb(var(--shade-rgb) / 0.2);
  }
  .sheet {
    width: min(920px, var(--vw, 100vw));
    max-height: min(calc(var(--vh, 100vh) * 0.78), 720px);
    display: flex;
    flex-direction: column;
    background: var(--paper);
    border: 1px solid var(--rule);
    border-bottom: 0;
    border-radius: 22px 22px 0 0;
    box-shadow: var(--shadow);
    padding-bottom: env(safe-area-inset-bottom);
  }
  header {
    display: flex;
    align-items: center;
    padding: 8px 8px 0 16px;
  }
  header nav {
    display: flex;
    gap: 2px;
    margin-right: auto;
  }
  header nav button {
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--slate);
  }
  header nav button[aria-pressed="true"] {
    color: var(--graphite);
    font-weight: 500;
    box-shadow: inset 0 -2px 0 var(--strata);
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .icon {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
    background: transparent;
  }
  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .hint {
    margin: 4px 16px 12px;
    color: var(--slate);
    font-size: 12px;
  }

  .pages {
    flex: 1;
    overflow-y: auto;
    list-style: none;
    margin: 0;
    padding: 4px 16px 16px;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
    gap: 20px 16px;
    touch-action: pan-y;
  }
  .pages li {
    position: relative;
    display: grid;
    justify-items: center;
    gap: 6px;
  }
  .thumb {
    width: 100%;
    padding: 0;
    border: 1px solid var(--rule);
    border-radius: 3px;
    background: var(--surface);
    overflow: hidden;
    line-height: 0;
    min-height: 60px;
  }
  .thumb img {
    width: 100%;
    display: block;
    -webkit-user-drag: none;
  }
  .current .thumb {
    border-color: var(--slate);
  }
  .current .num {
    color: var(--graphite);
    font-weight: 500;
  }
  .thumb[aria-pressed="true"] {
    outline: 3px solid var(--strata);
    outline-offset: 2px;
  }
  .dragging {
    opacity: 0.35;
  }
  .drop-before::before,
  .drop-after::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 24px;
    width: 3px;
    border-radius: 2px;
    background: var(--strata);
  }
  .drop-before::before {
    left: -10px;
  }
  .drop-after::after {
    right: -10px;
  }
  .num {
    font-size: 12px;
    color: var(--slate);
    font-variant-numeric: tabular-nums;
  }
  .check {
    position: absolute;
    top: 4px; /* inside the tile: the scrolling list clipped a circle hanging over the edge */
    right: 4px;
    width: 32px;
    height: 32px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 1px solid var(--rule);
    border-radius: 50%;
    background: var(--paper);
    color: transparent;
  }
  .check::after {
    content: "";
    position: absolute;
    inset: -6px;
  }
  .check[aria-pressed="true"] {
    background: var(--strata);
    border-color: var(--strata);
    color: var(--on-strata);
  }

  footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    padding: 8px 12px;
    border-top: 1px solid var(--rule);
  }
  .count {
    margin-right: auto;
    padding-left: 4px;
    font-variant-numeric: tabular-nums;
  }
  .quiet {
    min-height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: 12px;
    background: transparent;
  }
  .quiet:not(:disabled):hover {
    background: var(--film);
  }
  .danger {
    color: var(--danger);
  }

  .setup {
    overflow-y: auto;
    padding: 8px 16px 20px;
    display: grid;
    gap: 16px;
  }
  fieldset {
    margin: 0;
    padding: 0;
    border: 0;
    display: grid;
    gap: 8px;
  }
  legend {
    font-size: 12px;
    color: var(--slate);
    padding-bottom: 6px;
  }
  .seg {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .seg button {
    min-height: 44px;
    padding: 0 14px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--surface);
  }
  .seg button[aria-pressed="true"] {
    border-color: var(--strata);
    box-shadow: inset 0 0 0 1px var(--strata);
    font-weight: 500;
  }
  .custom {
    display: flex;
    gap: 16px;
  }
  .custom label {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .custom input {
    width: 80px;
    min-height: 44px;
    padding: 0 8px;
    font: inherit;
    border: 1px solid var(--rule);
    border-radius: 12px;
  }
  .convert {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
  }
  .convert .note {
    margin: 0;
    color: var(--slate);
    font-size: 13px;
  }
  .colors {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  .swatch {
    width: 36px;
    height: 36px;
    padding: 0;
    border-radius: 50%;
    border: 3px solid var(--paper);
    background: var(--ink);
    box-shadow: 0 0 0 1px var(--slate);
    position: relative;
  }
  .swatch::after {
    content: "";
    position: absolute;
    inset: -7px;
  }
  /* Dark pages: lightness flipped, hue kept (close to ink/flip.ts). */
  img.flip {
    filter: invert(1) hue-rotate(180deg);
  }
  .swatch.none {
    background: linear-gradient(to top right, transparent calc(50% - 1px), var(--danger) calc(50% - 1px), var(--danger) calc(50% + 1px), transparent calc(50% + 1px)), #ffffff;
  }
  .swatch.textured {
    overflow: hidden;
  }
  .swatch.textured canvas {
    width: 100%;
    height: 100%;
    border-radius: 50%;
    display: block;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .swatch[aria-pressed="true"] {
    box-shadow: 0 0 0 2px var(--strata);
  }
  .picker {
    position: fixed;
    z-index: 6;
    inset: 0;
    margin: auto;
    width: min(380px, calc(var(--vw, 100vw) - 32px));
    height: fit-content;
    max-height: min(520px, calc(var(--vh, 100vh) - 64px));
    display: flex;
    flex-direction: column;
    padding: 20px 20px 12px;
    border: 1px solid var(--rule);
    border-radius: 16px;
    background: var(--paper);
    box-shadow: var(--shadow);
  }
  .picker h2 {
    margin: 0 0 4px;
    font-size: 19px;
  }
  .picker .hint {
    margin: 0 0 8px;
  }
  .picker ul {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow-y: auto;
  }
  .picker li button {
    width: 100%;
    min-height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    text-align: left;
  }
  .picker li button:hover {
    background: var(--film);
  }
  .meta {
    font-size: 12px;
    color: var(--slate);
  }
  .picker .actions {
    display: flex;
    justify-content: flex-end;
    padding-top: 8px;
  }

  .ghost {
    position: fixed;
    z-index: 7;
    width: 96px;
    translate: -50% -50%;
    pointer-events: none;
    box-shadow: var(--shadow);
    rotate: -3deg;
  }
  .ghost img {
    width: 100%;
    display: block;
    border: 1px solid var(--rule);
  }
</style>
