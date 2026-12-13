<script lang="ts">
  import { canSave } from "$lib/doc/io";
  import type { Tabs } from "$lib/doc/tabs.svelte";

  let { tabs }: { tabs: Tabs } = $props();
  let dialog: HTMLDialogElement;

  // Native <dialog>: focus trap, Esc and the backdrop come with showModal().
  $effect(() => {
    if (tabs.confirming && !dialog.open) dialog.showModal();
    else if (!tabs.confirming && dialog.open) dialog.close();
  });

  const choose = (c: "save" | "discard" | "cancel") => tabs.confirming?.resolve(c);
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="close-title"
  oncancel={(e) => (e.preventDefault(), choose("cancel"))}
  onclick={(e) => e.target === dialog && choose("cancel")}
>
  {#if tabs.confirming}
    {@const t = tabs.confirming.tab}
    <h2 id="close-title">Save changes to “{t.title}”?</h2>
    <p>
      {#if !t.path}This note hasn't been saved yet. Saving puts it in your Strata notes folder.{:else}Your latest changes aren't in the file.{/if}
      If you don't save, they're lost.
    </p>
    <div class="actions">
      <button class="quiet" onclick={() => choose("cancel")}>Cancel</button>
      <button class="quiet" onclick={() => choose("discard")}>Don't save</button>
      <button class="primary" disabled={!canSave} onclick={() => choose("save")}>Save and close</button>
    </div>
  {/if}
</dialog>

<style>
  dialog {
    width: min(420px, calc(var(--vw, 100vw) - 32px));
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
    margin: 0 0 8px;
    font-size: 19px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  p {
    margin: 0 0 20px;
    color: var(--slate);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
  }
  button {
    min-height: 44px;
    padding: 0 16px;
    border-radius: 12px;
    font: inherit;
    cursor: pointer;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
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
</style>
