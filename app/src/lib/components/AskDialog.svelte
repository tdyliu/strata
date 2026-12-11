<script lang="ts" module>
  /** A question for AskDialog: a text field (`value` given) or just a confirmation. */
  export interface Ask {
    title: string;
    body?: string;
    /** Label of the text field; omit for a yes/no question. */
    label?: string;
    value?: string;
    confirm: string;
    /** A second answer beside Cancel and confirm; resolves as "alt". */
    alt?: string;
    danger?: boolean;
    resolve: (answer: string | null) => void;
  }
</script>

<script lang="ts">
  let { ask }: { ask: Ask | null } = $props();
  let dialog: HTMLDialogElement;
  let value = $state("");

  $effect(() => {
    if (ask && !dialog.open) {
      value = ask.value ?? "";
      dialog.showModal();
    } else if (!ask && dialog.open) dialog.close();
  });

  const done = (answer: string | null) => ask?.resolve(answer);
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="ask-title"
  oncancel={(e) => (e.preventDefault(), done(null))}
  onclick={(e) => e.target === dialog && done(null)}
>
  {#if ask}
    <form
      method="dialog"
      onsubmit={(e) => {
        e.preventDefault();
        if (ask?.label === undefined || value.trim()) done(ask?.label === undefined ? "" : value.trim());
      }}
    >
      <h2 id="ask-title">{ask.title}</h2>
      {#if ask.body}<p>{ask.body}</p>{/if}
      {#if ask.label !== undefined}
        <label>
          <span>{ask.label}</span>
          <!-- svelte-ignore a11y_autofocus -->
          <input bind:value autofocus onfocus={(e) => e.currentTarget.select()} />
        </label>
      {/if}
      <div class="actions">
        <button type="button" class="quiet" onclick={() => done(null)}>Cancel</button>
        {#if ask.alt}<button type="button" class="quiet" onclick={() => done("alt")}>{ask.alt}</button>{/if}
        <button type="submit" class="primary" class:danger={ask.danger} disabled={ask.label !== undefined && !value.trim()}>
          {ask.confirm}
        </button>
      </div>
    </form>
  {/if}
</dialog>

<style>
  dialog {
    width: min(400px, calc(var(--vw, 100vw) - 32px));
    padding: 20px 20px 16px;
    border: 1px solid var(--rule);
    border-radius: 16px;
    background: var(--paper);
    color: var(--graphite);
    box-shadow: var(--shadow);
  }
  dialog::backdrop {
    background: rgb(var(--shade-rgb) / 0.28);
  }
  h2 {
    margin: 0 0 8px;
    font-size: 19px;
    font-weight: 600;
  }
  p {
    margin: 0 0 12px;
    color: var(--slate);
    line-height: 1.45;
  }
  label {
    display: grid;
    gap: 6px;
    font-size: 12px;
    color: var(--slate);
  }
  input {
    font: inherit;
    font-size: 15px;
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--surface);
    color: var(--graphite);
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
    margin-top: 16px;
  }
  button {
    font: inherit;
    min-height: 44px;
    padding: 0 16px;
    border-radius: 12px;
    border: 0;
    cursor: pointer;
  }
  .quiet {
    background: transparent;
    color: var(--graphite);
  }
  .primary {
    background: var(--strata);
    color: var(--on-strata);
    font-weight: 600;
  }
  .primary.danger {
    background: var(--danger);
  }
  .primary:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
