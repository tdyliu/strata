<script lang="ts">
  import type { Tabs } from "$lib/doc/tabs.svelte";

  let { tabs }: { tabs: Tabs } = $props();
  let dialog: HTMLDialogElement;
  let value = $state("");

  $effect(() => {
    if (tabs.passwordAsk && !dialog.open) {
      value = "";
      dialog.showModal();
    } else if (!tabs.passwordAsk && dialog.open) dialog.close();
  });

  const answer = (pw: string | null) => tabs.passwordAsk?.resolve(pw);
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="pw-title"
  oncancel={(e) => (e.preventDefault(), answer(null))}
  onclick={(e) => e.target === dialog && answer(null)}
>
  {#if tabs.passwordAsk}
    <form method="dialog" onsubmit={(e) => (e.preventDefault(), answer(value))}>
      <h2 id="pw-title">“{tabs.passwordAsk.name}” is password protected</h2>
      <label>
        <span>{tabs.passwordAsk.wrong ? "That password didn't work. Try again." : "Enter the password to open it."}</span>
        <!-- svelte-ignore a11y_autofocus -->
        <input type="password" autocomplete="off" bind:value autofocus aria-invalid={tabs.passwordAsk.wrong} />
      </label>
      <div class="actions">
        <button type="button" class="quiet" onclick={() => answer(null)}>Cancel</button>
        <button type="submit" class="primary" disabled={!value}>Open</button>
      </div>
    </form>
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
  label span {
    display: block;
    margin-bottom: 8px;
    color: var(--slate);
  }
  input {
    box-sizing: border-box;
    width: 100%;
    min-height: 44px;
    padding: 0 12px;
    margin-bottom: 20px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: transparent;
    color: inherit;
    font: inherit;
  }
  input:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  .actions {
    display: flex;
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
