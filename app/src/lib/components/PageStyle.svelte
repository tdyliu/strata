<script lang="ts">
  import { keepScroll } from "./scroll";
  import { open as openDialog } from "@tauri-apps/plugin-dialog";
  import type { NoteDoc } from "$lib/doc/note";
  import * as io from "$lib/doc/io";
  import { pageSizeOf, DEFAULT_SETUP, type Setup } from "$lib/doc/paper";
  import { drawPage } from "$lib/doc/thumbs";
  import { pageStyles, type StyleChoice, type StyleCtx } from "$lib/doc/pagestyle";
  import { bgBitmapReady } from "$lib/pdf/bg";
  import PdfPagePicker from "./PdfPagePicker.svelte";

  let {
    doc,
    files,
    pages,
    rev,
  }: {
    doc: NoteDoc;
    files: Map<string, Uint8Array>;
    /** The pages a choice applies to. */
    pages: number[];
    /** Bumped on every doc change, so previews and the current marker refresh. */
    rev: number;
  } = $props();

  let makeDefault = $state(true); // in Page setup, a pick usually means "this note looks like this"
  let busy = $state(false);
  let error = $state("");
  let picking: { bytes: Uint8Array; resolve: (p: number[] | null) => void } | null = $state(null);

  const setup = $derived((void rev, doc.setup));
  const first = $derived((void rev, doc.pages.get(pages[0])));
  const size = $derived(first ? pageSizeOf(setup, first) : ([794, 1123] as [number, number]));
  const current = $derived.by(() => {
    void rev;
    if (!first) return "";
    const bg = first.get("bg") as { asset: string; index?: number } | undefined;
    return bg ? `bg:${bg.asset}:${bg.index ?? ""}` : `template:${first.get("template") ?? "blank"}`;
  });
  const groups = $derived((void rev, pageStyles().map((s) => ({ s, choices: s.choices({ doc, pages, files }) }))));

  function isCurrent(c: StyleChoice): boolean {
    const p = c.preview;
    if (!p) return false;
    if ("template" in p) return current === `template:${p.template}`;
    return current === `bg:${p.bg.asset}:${"index" in p.bg ? p.bg.index : ""}`;
  }

  async function pickFile(kind: "pdf" | "image"): Promise<{ bytes: Uint8Array; name: string } | null> {
    const extensions = kind === "pdf" ? ["pdf"] : ["png", "jpg", "jpeg"];
    if (io.native) {
      const path = await openDialog({ multiple: false, filters: [{ name: kind === "pdf" ? "PDF" : "Image", extensions }] });
      return path ? { bytes: await io.readBytes(path), name: io.titleFromPath(path) } : null;
    }
    // Browser build (tests, preview): a file input.
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = extensions.map((e) => `.${e}`).join(",");
      input.onchange = async () => {
        const f = input.files?.[0];
        resolve(f ? { bytes: new Uint8Array(await f.arrayBuffer()), name: f.name } : null);
      };
      input.oncancel = () => resolve(null);
      input.click();
    });
  }

  const pickPdfPages = (bytes: Uint8Array) => new Promise<number[] | null>((resolve) => (picking = { bytes, resolve }));

  async function choose(c: StyleChoice) {
    const ctx: StyleCtx = { doc, pages, files, pickFile, pickPdfPages };
    busy = true;
    error = "";
    try {
      await c.apply(ctx);
      if (makeDefault && c.preview && "template" in c.preview) doc.setSetup({ template: c.preview.template });
    } catch (e) {
      error = `Couldn't change the page: ${e instanceof Error ? e.message : e}`;
    } finally {
      busy = false;
    }
  }

  /** Draws a choice's preview at the target page's shape. */
  function preview(node: HTMLCanvasElement, args: { c: StyleChoice; size: [number, number]; color: string }) {
    let alive = true;
    const render = async ({ c, size: [w, h], color }: typeof args) => {
      const p = c.preview!;
      node.width = 112;
      const shape: [number, number] = "size" in p ? p.size : [w, h];
      const turned = "rotate" in p && (p.rotate === 90 || p.rotate === 270);
      const [sw, sh] = turned ? [shape[1], shape[0]] : shape;
      node.height = Math.round((112 * sh) / sw);
      const ctx = node.getContext("2d")!;
      if ("template" in p) {
        const s: Setup = { ...DEFAULT_SETUP, paper: "custom", w: sw, h: sh, color, template: p.template };
        const stub = { get: (k: string) => (k === "template" ? p.template : k === "strokes" ? { toArray: () => [] } : undefined) };
        drawPage(ctx, stub as never, s, 224 / sw); // the top-left corner at 2x, so fine rulings show
        return;
      }
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, node.width, node.height);
      const bmp = await bgBitmapReady({ ...p.bg, rotate: p.rotate }, 224);
      if (alive && bmp) ctx.drawImage(bmp, 0, 0, node.width, node.height);
    };
    void render(args);
    return {
      update: (a: typeof args) => void render(a),
      destroy: () => (alive = false),
    };
  }
</script>

<div class="style" use:keepScroll={"page-style"}>
  <p class="hint">
    {pages.length === 1 ? `Page ${pages[0] + 1}` : `${pages.length} pages`}. Pick what the page shows under your ink. Ink stays as it is.
  </p>
  <label class="default"><input type="checkbox" bind:checked={makeDefault} /> Use it for new pages too</label>
  {#if error}<p class="error" role="alert">{error}</p>{/if}

  {#each groups as { s, choices } (s.id)}
    {#if choices.length}
      <section aria-label={s.label}>
        <h3>{s.label}</h3>
        <div class="cards">
          {#each choices as c (c.id)}
            {#if c.preview}
              <button class="card" disabled={busy} aria-pressed={isCurrent(c)} onclick={() => choose(c)}>
                <canvas use:preview={{ c, size, color: setup.color }} aria-hidden="true"></canvas>
                <span>{c.label}</span>
              </button>
            {:else}
              <button class="action" disabled={busy} onclick={() => choose(c)}>{c.label}</button>
            {/if}
          {/each}
        </div>
      </section>
    {/if}
  {/each}
</div>

{#if picking}
  <PdfPagePicker
    bytes={picking.bytes}
    onpick={(p) => {
      picking?.resolve(p);
      picking = null;
    }}
  />
{/if}

<style>
  .style {
    overflow-y: auto;
    padding: 0 16px 20px;
  }
  .hint {
    margin: 0 0 8px;
    color: var(--slate);
  }
  .default {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .default input {
    width: 20px;
    height: 20px;
    accent-color: var(--strata);
  }
  .error {
    color: var(--danger);
  }
  h3 {
    margin: 16px 0 8px;
    font-size: 15px;
    font-weight: 600;
  }
  .cards {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .card {
    display: grid;
    justify-items: center;
    align-content: start;
    gap: 6px;
    padding: 6px;
    border: 1px solid transparent;
    border-radius: 12px;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .card canvas {
    width: 112px;
    border: 1px solid var(--rule);
    border-radius: 3px;
  }
  .card[aria-pressed="true"] {
    border-color: var(--strata);
    font-weight: 600;
  }
  .action {
    min-height: 44px;
    padding: 0 16px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .card:focus-visible,
  .action:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
