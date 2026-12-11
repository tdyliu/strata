<script lang="ts">
  import { onDestroy } from "svelte";
  import { openPdf, type PDFDocumentProxy } from "$lib/pdf/pdfjs";

  let { bytes, onpick }: { bytes: Uint8Array; onpick: (pages: number[] | null) => void } = $props();

  let dialog: HTMLDialogElement;
  let count = $state(0);
  let chosen: number[] = $state([]);
  let error = $state("");
  let pdf: PDFDocumentProxy | null = null;

  $effect(() => {
    dialog.showModal();
    openPdf(bytes).then(
      (d) => {
        pdf = d;
        count = d.numPages;
        chosen = [0];
      },
      (e) => (error = `Couldn't read this PDF: ${e instanceof Error ? e.message : e}`),
    );
  });
  onDestroy(() => void pdf?.loadingTask.destroy());

  function toggle(i: number) {
    chosen = chosen.includes(i) ? chosen.filter((x) => x !== i) : [...chosen, i].sort((a, b) => a - b);
  }

  /** Renders page `i` as a 112 px thumbnail once the canvas exists. */
  function thumb(node: HTMLCanvasElement, i: number) {
    let alive = true;
    void (async () => {
      if (!pdf) return;
      const page = await pdf.getPage(i + 1);
      const vp = page.getViewport({ scale: 112 / page.getViewport({ scale: 1 }).width });
      node.width = Math.round(vp.width);
      node.height = Math.round(vp.height);
      if (alive) await page.render({ canvasContext: node.getContext("2d")!, canvas: node, viewport: vp }).promise;
    })();
    return { destroy: () => (alive = false) };
  }
</script>

<dialog bind:this={dialog} aria-labelledby="pdfpick-title" oncancel={(e) => (e.preventDefault(), onpick(null))}>
  <h2 id="pdfpick-title">Choose pages</h2>
  <p class="hint">The first page you choose replaces this page's look; the rest are added after it.</p>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="grid">
    {#each { length: count } as _, i (i)}
      <button class="pg" aria-pressed={chosen.includes(i)} aria-label="Page {i + 1}" onclick={() => toggle(i)}>
        <canvas use:thumb={i} aria-hidden="true"></canvas>
        <span>{i + 1}</span>
      </button>
    {/each}
  </div>
  <div class="actions">
    <button class="quiet" onclick={() => (chosen = chosen.length === count ? [] : Array.from({ length: count }, (_, i) => i))}>
      {chosen.length === count ? "Select none" : "Select all"}
    </button>
    <span class="spacer"></span>
    <button class="quiet" onclick={() => onpick(null)}>Cancel</button>
    <button class="primary" disabled={!chosen.length} onclick={() => onpick(chosen)}>
      Use {chosen.length === 1 ? "1 page" : `${chosen.length} pages`}
    </button>
  </div>
</dialog>

<style>
  dialog {
    width: min(640px, calc(var(--vw, 100vw) - 32px));
    max-height: min(640px, calc(var(--vh, 100vh) - 64px));
    padding: 20px;
    border: 1px solid var(--rule);
    border-radius: 16px;
    background: var(--paper);
    color: var(--graphite);
    box-shadow: var(--shadow);
  }
  dialog[open] {
    display: flex;
    flex-direction: column;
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
    margin: 0 0 12px;
    color: var(--slate);
  }
  .error {
    color: var(--danger);
  }
  .grid {
    overflow-y: auto;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(128px, 1fr));
    gap: 12px;
    padding: 4px;
  }
  .pg {
    display: grid;
    justify-items: center;
    gap: 4px;
    padding: 6px;
    border: 3px solid transparent;
    border-radius: 12px;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .pg canvas {
    width: 112px;
    background: var(--surface);
    border: 1px solid var(--rule);
  }
  .pg[aria-pressed="true"] {
    border-color: var(--strata);
  }
  .actions {
    display: flex;
    gap: 8px;
    margin-top: 12px;
  }
  .spacer {
    flex: 1;
  }
  button.quiet,
  button.primary {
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
  .primary:disabled {
    opacity: 0.45;
    cursor: default;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
