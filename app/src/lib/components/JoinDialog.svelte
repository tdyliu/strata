<script lang="ts">
  import { fit } from "./fit";

  /** Join someone's shared note: paste their link, or type the 8-character code from their Share sheet. */
  let { onjoin, onclose }: { onjoin: (text: string) => Promise<string | null>; onclose: () => void } = $props();

  let text = $state("");
  let error = $state("");
  let busy = $state(false);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!text.trim() || busy) return;
    busy = true;
    error = (await onjoin(text)) ?? "";
    busy = false;
    if (!error) onclose();
  }
</script>

<div class="wrap" role="presentation" onclick={(e) => e.target === e.currentTarget && onclose()}>
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="join-title" use:fit>
  <form onsubmit={submit}>
    <h2 id="join-title">Join a shared note</h2>
    <p class="hint">Paste the link someone sent you, or type the code shown under their Share sheet.</p>
    <!-- svelte-ignore a11y_autofocus -->
    <input
      bind:value={text}
      autofocus
      autocomplete="off"
      autocapitalize="characters"
      spellcheck="false"
      placeholder="ABCD 2345 or a link"
      aria-label="Code or link"
      aria-invalid={!!error}
      onkeydown={(e) => e.key === "Escape" && onclose()}
    />
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions">
      <button type="button" class="quiet" onclick={onclose}>Cancel</button>
      <button type="submit" class="primary" disabled={!text.trim() || busy}>{busy ? "Joining…" : "Join"}</button>
    </div>
  </form>
  </div>
</div>

<style>
  .wrap {
    position: fixed;
    inset: 0;
    z-index: 40;
    display: grid;
    place-items: center;
    background: rgb(var(--shade-rgb) / 0.28);
  }
  .dialog {
    width: min(380px, calc(100vw - 32px));
    padding: 20px;
    border-radius: 16px;
    background: var(--paper);
    color: var(--graphite);
    box-shadow: 0 8px 32px rgb(0 0 0 / 0.16), 0 0 0 1px var(--rule);
  }
  h2 {
    margin: 0 0 8px;
    font-size: 17px;
    font-weight: 500;
  }
  .hint {
    margin: 0 0 16px;
    color: var(--slate);
    font-size: 14px;
    line-height: 1.5;
  }
  input {
    width: 100%;
    box-sizing: border-box;
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--rule);
    border-radius: 10px;
    background: var(--surface);
    color: inherit;
    font: inherit;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.04em;
  }
  input:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 1px;
  }
  .error {
    margin: 8px 0 0;
    color: var(--danger);
    font-size: 13px;
    line-height: 1.45;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }
  button {
    min-height: 40px;
    padding: 0 16px;
    border: 0;
    border-radius: 10px;
    font: inherit;
    font-size: 14px;
  }
  .quiet {
    background: transparent;
    color: var(--slate);
  }
  .primary {
    background: var(--graphite);
    color: var(--paper);
  }
  .primary:disabled {
    opacity: 0.5;
  }
</style>
