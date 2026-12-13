<script lang="ts">
  import { save as saveDialog } from "@tauri-apps/plugin-dialog";
  import { canSave, native } from "$lib/doc/io";
  import { writeZip } from "$lib/web/zip";
  import type { Tab, Tabs } from "$lib/doc/tabs.svelte";
  import { exporters, type Exporter } from "$lib/export/registry";
  import "$lib/export/builtins";
  import { untrack } from "svelte";

  let {
    tabs,
    tab,
    current,
    selection = [],
    onclose,
  }: { tabs: Tabs; tab: Tab; current: number; selection?: number[]; onclose: () => void } = $props();

  let dialog: HTMLDialogElement;
  // Outside the app files download (or go to the share sheet); a .strata copy needs a place to save the note.
  const list = exporters().filter((e) => canSave || e.id !== "strata.note");
  let id = $state(list[0].id);
  const ex = $derived(list.find((e) => e.id === id)!);
  const opts: Record<string, Record<string, unknown>> = $state(Object.fromEntries(list.map((e) => [e.id, { ...(e.defaults ?? {}) }])));
  const o = $derived(opts[id]);
  let which = $state<"all" | "current" | "selected">(untrack(() => (selection.length > 1 ? "selected" : "all")));
  let busy = $state(false);
  let error = $state("");

  const count = $derived(tab.doc.pages.length);
  const pages = $derived(which === "all" ? [...Array(count).keys()] : which === "current" ? [current] : selection);
  const files = $derived(ex.perPage ? pages.length : 1);

  $effect(() => {
    dialog.showModal();
  });

  /** Web: the share sheet where there is one (iPad, iPhone, Android), else a download. */
  async function download(name: string, bytes: Uint8Array) {
    const file = new File([bytes as BlobPart], name);
    if (navigator.canShare?.({ files: [file] })) {
      try {
        return await navigator.share({ files: [file] });
      } catch (e) {
        if ((e as DOMException).name === "AbortError") return;
      }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes as BlobPart]));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  async function go(e: Exporter) {
    error = "";
    busy = true;
    try {
      if (native) {
        const path = await saveDialog({ defaultPath: `${tab.title}.${e.ext}`, filters: [{ name: e.label, extensions: [e.ext] }] });
        if (!path) return;
        if (await tabs.exportTab(tab, e, o, pages, path)) onclose();
        else error = tab.error;
        return;
      }
      const out = await e.run({ doc: tab.doc, files: tab.files, title: tab.title, pages }, o);
      for (const f of out) {
        if ("note" in f) await download(f.name, await tabs.noteBytes(tab));
        else if ("zip" in f) await download(f.name, await writeZip(f.zip));
        else await download(f.name, f.bytes);
      }
      onclose();
    } catch (err) {
      error = `Couldn't export: ${err instanceof Error ? err.message : err}`;
    } finally {
      busy = false;
    }
  }
</script>

<dialog bind:this={dialog} aria-labelledby="export-title" oncancel={(e) => (e.preventDefault(), busy || onclose())}>
  <form
    method="dialog"
    onsubmit={(e) => {
      e.preventDefault();
      go(ex);
    }}
  >
    <h2 id="export-title">Export {tab.title}</h2>
    <div class="cols">
      <fieldset class="formats">
        <legend>Format</legend>
        {#each list as e (e.id)}
          <label class:on={id === e.id}>
            <input type="radio" name="format" value={e.id} bind:group={id} />
            <span>{e.label}</span>
            <span class="ext">.{e.ext}</span>
          </label>
        {/each}
      </fieldset>
      <div class="side">
        <fieldset>
          <legend>Pages</legend>
          <label><input type="radio" name="pages" value="all" bind:group={which} /> All {count}</label>
          <label><input type="radio" name="pages" value="current" bind:group={which} /> This page ({current + 1})</label>
          {#if selection.length > 1}
            <label><input type="radio" name="pages" value="selected" bind:group={which} /> Selected ({selection.length})</label>
          {/if}
        </fieldset>
        {#if ex.fields?.length}
          <fieldset>
            <legend>Options</legend>
            {#each ex.fields as f (f.key)}
              {#if f.kind === "select"}
                <label class="row">
                  <span>{f.label}</span>
                  <select bind:value={o[f.key]}>
                    {#each f.choices as [v, l] (v)}<option value={v}>{l}</option>{/each}
                  </select>
                </label>
              {:else}
                <label class="row"><span>{f.label}</span><input type="checkbox" role="switch" bind:checked={o[f.key] as boolean} /></label>
              {/if}
            {/each}
          </fieldset>
        {/if}
        {#if ex.options}<ex.options opts={o} />{/if}
        <p class="hint">
          {#if files > 1}{files} files, named {tab.title}-1.{ex.ext} to {tab.title}-{files}.{ex.ext}{:else}One file{/if}
        </p>
      </div>
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions">
      <button type="button" class="quiet" disabled={busy} onclick={onclose}>Cancel</button>
      <button type="submit" class="primary" disabled={busy || !pages.length}>{busy ? "Exporting…" : "Export…"}</button>
    </div>
  </form>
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
    margin: 0 0 12px;
    font-size: 19px;
    font-weight: 600;
  }
  .cols {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
    gap: 16px;
  }
  @media (max-width: 520px) {
    .cols {
      grid-template-columns: 1fr;
    }
  }
  fieldset {
    margin: 0 0 12px;
    padding: 0;
    border: 0;
  }
  legend {
    margin-bottom: 4px;
    color: var(--slate);
    font-size: 13px;
    font-weight: 600;
  }
  label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    cursor: pointer;
  }
  input[type="radio"],
  input[type="checkbox"] {
    accent-color: var(--strata);
  }
  .formats label {
    padding: 0 10px;
    border-radius: 10px;
  }
  .formats label.on {
    background: color-mix(in srgb, var(--strata) 10%, transparent);
  }
  .formats input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .formats label:has(input:focus-visible) {
    outline: 2px solid var(--strata);
    outline-offset: -2px;
  }
  .ext {
    margin-left: auto;
    color: var(--slate);
    font-size: 13px;
  }
  .row {
    justify-content: space-between;
  }
  .row select {
    min-height: 36px;
    font: inherit;
  }
  .hint {
    margin: 0;
    color: var(--slate);
    font-size: 13px;
  }
  .error {
    color: var(--danger);
    font-size: 14px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 8px;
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
    opacity: 0.5;
    cursor: default;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
