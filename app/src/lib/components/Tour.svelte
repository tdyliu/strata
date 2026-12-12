<script lang="ts">
  import { fade } from "svelte/transition";

  /** A few cards the first time a note opens. Each one names a thing to try, not a feature list. */
  let { ondone }: { ondone: () => void } = $props();

  const STEPS: [string, string][] = [
    ["Write and move", "The pen writes. One finger pans, two fingers zoom and turn the page."],
    ["Brushes keep their colour", "Pick a brush on the toolbar: each one remembers its ink, so a highlighter stays yellow. Tap the chosen brush again for its settings."],
    ["The pen's side button", "Hold it while touching the page to erase. Click it while the pen hovers to open the tool wheel."],
    ["Select with a held finger", "Hold a finger still on the page, then draw around what you want to move or copy."],
    ["Make it yours", "Settings, under Input, tunes pressure, the finger and the pen button. Look has the toolbar; this tour is under Input too."],
  ];
  let i = $state(0);
  const last = $derived(i === STEPS.length - 1);
</script>

<div class="tour" role="dialog" aria-labelledby="tour-title" aria-describedby="tour-body" transition:fade={{ duration: 150 }}>
  {#key i}
    <div class="body" in:fade={{ duration: 150 }}>
      <h2 id="tour-title">{STEPS[i][0]}</h2>
      <p id="tour-body">{STEPS[i][1]}</p>
    </div>
  {/key}
  <div class="foot">
    <span class="dots" aria-label="Step {i + 1} of {STEPS.length}">
      {#each STEPS as _, k (k)}<span class:on={k === i}></span>{/each}
    </span>
    {#if !last}<button class="quiet" onclick={ondone}>Skip</button>{/if}
    <button class="primary" onclick={() => (last ? ondone() : i++)}>{last ? "Start writing" : "Next"}</button>
  </div>
</div>

<style>
  .tour {
    position: fixed;
    left: 50%;
    bottom: calc(max(16px, env(safe-area-inset-bottom)) + 72px);
    translate: -50% 0;
    z-index: 6;
    width: min(400px, calc(100vw - 32px));
    padding: 20px;
    border-radius: 16px;
    background: var(--surface);
    border: 1px solid var(--rule);
    box-shadow: 0 8px 28px rgb(var(--shade-rgb) / 0.18);
    color: var(--graphite);
  }
  .body {
    min-height: 88px;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 500;
  }
  p {
    margin: 0;
    color: var(--slate);
    font-size: 14px;
    line-height: 1.5;
  }
  .foot {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 16px;
  }
  .dots {
    display: flex;
    gap: 6px;
    margin-right: auto;
  }
  .dots span {
    width: 6px;
    height: 6px;
    border-radius: 3px;
    background: var(--rule);
    transition: width var(--t-fast, 150ms) var(--ease, ease-out);
  }
  /* The current step is a short ledge. */
  .dots span.on {
    width: 16px;
    background: var(--strata);
  }
  button {
    min-height: 40px;
    padding: 0 16px;
    border-radius: 10px;
    border: 0;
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
</style>
