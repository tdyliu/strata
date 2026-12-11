<script lang="ts">
  import type { PdfMode } from "$lib/export/pdf";
  import type { PdfChoice } from "$lib/doc/tabs.svelte";

  let { ask }: { ask: { mode: PdfMode; resolve: (c: PdfChoice | null) => void } | null } = $props();

  let dialog: HTMLDialogElement;
  let mode: PdfMode = $state("strata");
  let dpi: 150 | 300 | 600 = $state(300);

  const MODES: { id: PdfMode; name: string; body: string }[] = [
    { id: "strata", name: "Strata PDF", body: "Opens anywhere. Strata reopens it with your ink, layers and highlights still editable." },
    { id: "universal", name: "Universal PDF", body: "Everything drawn into the page and forms filled in, for apps that show annotations poorly." },
    { id: "redact", name: "Flatten & redact", body: "Every page becomes a picture. Nothing under your marks survives: no text, links, forms or hidden data." },
  ];

  $effect(() => {
    if (ask && !dialog.open) {
      mode = ask.mode;
      dialog.showModal();
    } else if (!ask && dialog.open) dialog.close();
  });
</script>

<dialog bind:this={dialog} aria-labelledby="pdfsave-title" oncancel={(e) => (e.preventDefault(), ask?.resolve(null))}>
  <form
    method="dialog"
    onsubmit={(e) => {
      e.preventDefault();
      ask?.resolve({ mode, dpi });
    }}
  >
    <h2 id="pdfsave-title">Save as PDF</h2>
    <fieldset>
      <legend class="sr">Kind of PDF</legend>
      {#each MODES as m (m.id)}
        <label class="mode" class:on={mode === m.id}>
          <input type="radio" name="mode" value={m.id} bind:group={mode} />
          <span><strong>{m.name}</strong><span class="body">{m.body}</span></span>
        </label>
      {/each}
    </fieldset>
    {#if mode === "redact"}
      <label class="dpi">
        <span>Resolution</span>
        <select bind:value={dpi}>
          <option value={150}>150 dpi (smaller file)</option>
          <option value={300}>300 dpi</option>
          <option value={600}>600 dpi (sharpest)</option>
        </select>
      </label>
    {/if}
    <div class="actions">
      <button type="button" class="quiet" onclick={() => ask?.resolve(null)}>Cancel</button>
      <button type="submit" class="primary">Save</button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(460px, calc(var(--vw, 100vw) - 32px));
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
    margin: 0 0 12px;
    font-size: 19px;
    font-weight: 600;
  }
  fieldset {
    display: grid;
    gap: 8px;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .mode {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 10px 12px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    cursor: pointer;
  }
  .mode.on {
    border-color: var(--strata);
    box-shadow: inset 0 0 0 1px var(--strata);
  }
  .mode input {
    margin-top: 3px;
    accent-color: var(--strata);
  }
  .mode strong {
    display: block;
    font-weight: 600;
  }
  .body {
    color: var(--slate);
    font-size: 14px;
  }
  .dpi {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    margin-top: 8px;
  }
  .dpi select {
    min-height: 36px;
    font: inherit;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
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
  button:focus-visible,
  .mode:has(input:focus-visible) {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
