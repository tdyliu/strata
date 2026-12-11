<script lang="ts">
  import { GUIDES } from "$lib/import/guides";
  import { importers } from "$lib/import/registry";

  /** First run: bring notes in, or skip. `onimport` resolves false when the picker was cancelled. */
  let { onimport, onskip }: { onimport: () => Promise<boolean>; onskip: () => void } = $props();

  let skip: HTMLButtonElement | undefined = $state();
  $effect(() => skip?.focus());
  /** Escape skips; Tab stays inside the dialog. */
  function keys(e: KeyboardEvent) {
    if (e.key === "Escape") return void (e.stopPropagation(), onskip());
    if (e.key !== "Tab") return;
    const all = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("button, summary")];
    const [first, last] = [all[0], all[all.length - 1]];
    if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
    else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
  }
  const native = $derived(importers().map((i) => i.label).join(", "));
</script>

<div class="scrim">
  <div class="welcome" role="dialog" aria-modal="true" aria-labelledby="welcome-title" tabindex="-1" onkeydown={keys}>
    <button class="skip quiet" bind:this={skip} onclick={onskip}>Skip</button>
    <h2 id="welcome-title">Welcome to Strata</h2>
    <p>Bring notes from another app, or start fresh.</p>
    <button class="primary" onclick={() => void onimport()}>Import files</button>
    {#if native}<p class="hint">Opens {native} notes and PDFs.</p>{/if}
    <h3>From another app</h3>
    {#each GUIDES as g (g.app)}
      <details>
        <summary>{g.app}</summary>
        <ol>
          {#each g.steps as step, i (i)}<li>{step}</li>{/each}
        </ol>
      </details>
    {/each}
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    place-items: center;
    background: rgb(var(--shade-rgb) / 0.4);
    padding: 16px;
  }
  .welcome {
    position: relative;
    width: min(420px, 100%);
    max-height: 100%;
    overflow: auto;
    background: var(--surface);
    color: var(--graphite);
    border: 1px solid var(--rule);
    border-radius: 10px;
    padding: 24px;
  }
  .skip {
    position: absolute;
    top: 12px;
    right: 12px;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 20px;
  }
  h3 {
    margin: 24px 0 8px;
    font-size: 14px;
    color: var(--slate);
  }
  p {
    margin: 0 0 16px;
  }
  .hint {
    margin-top: 8px;
    font-size: 13px;
    color: var(--slate);
  }
  .primary {
    min-height: 44px;
    padding: 0 20px;
    border-radius: 6px;
    border: none;
    background: var(--strata);
    color: var(--on-strata);
    font: inherit;
    cursor: pointer;
  }
  .quiet {
    min-height: 44px;
    padding: 0 12px;
    border: none;
    background: none;
    color: var(--slate);
    font: inherit;
    cursor: pointer;
  }
  details {
    border-top: 1px solid var(--rule);
  }
  summary {
    min-height: 44px;
    display: flex;
    align-items: center;
    cursor: pointer;
  }
  ol {
    margin: 0 0 12px;
    padding-left: 20px;
  }
  button:focus-visible,
  summary:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
