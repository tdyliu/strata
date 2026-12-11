<script lang="ts">
  import { untrack } from "svelte";
  import type { BrushLibrary } from "$lib/brush/library.svelte";
  import type { PressureSpec } from "$lib/ink/pressure";
  import BrushSample from "./BrushSample.svelte";

  let {
    lib,
    color,
    size,
    pressure,
    onclose,
    onedit,
  }: {
    lib: BrushLibrary;
    color: string;
    size: number;
    pressure: PressureSpec;
    onclose: () => void;
    onedit?: (id: string) => void;
  } = $props();

  const MAX_QUICK = 6;
  // Open on the set that holds the active brush.
  let tab = $state(untrack(() => lib.sets.find((s) => s.brushes.some((b) => b.id === lib.active))?.id ?? lib.sets[0]?.id));
  const set = $derived(lib.sets.find((s) => s.id === tab) ?? lib.sets[0]);
  const quick = $derived(lib.quick.includes(lib.active));

  function toggleQuick() {
    lib.quick = quick ? lib.quick.filter((q) => q !== lib.active) : [...lib.quick, lib.active];
    lib.save();
  }

  $effect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onclose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
</script>

<!-- Non-modal: sits beside the rail and leaves the page drawable; pen-down on the page closes it. -->
<div class="panel" role="dialog" aria-label="Brushes">
  {#if lib.sets.length > 1}
    <div class="sets" role="tablist" aria-label="Brush sets">
      {#each lib.sets as s (s.id)}
        <button role="tab" aria-selected={s.id === set?.id} onclick={() => (tab = s.id)}>{s.name}</button>
      {/each}
    </div>
  {/if}

  <ul class="case">
    {#each set?.brushes ?? [] as b (b.id)}
      <li>
        <button class="brush" aria-pressed={b.id === lib.active} aria-label={b.def.name} onclick={() => (lib.active = b.id)}>
          <BrushSample def={b.def} {color} {size} {pressure} width={84} />
          <span>{b.def.name}</span>
        </button>
      </li>
    {/each}
  </ul>

  <div class="actions">
    {#if onedit}
      <button onclick={() => onedit(lib.active)}>Edit</button>
    {/if}
    <button onclick={() => (lib.active = lib.duplicate(lib.active))}>Duplicate</button>
    <button
      onclick={toggleQuick}
      disabled={!quick && lib.quick.length >= MAX_QUICK}
      title={!quick && lib.quick.length >= MAX_QUICK ? "Quick slots are full: remove one first" : undefined}
    >
      {quick ? "Remove from quick slots" : "Add to quick slots"}
    </button>
  </div>
</div>

<style>
  .panel {
    position: fixed;
    left: var(--beside-left);
    right: var(--beside-right);
    top: var(--beside-top);
    bottom: var(--beside-bottom);
    translate: var(--beside-shift);
    width: 300px;
    max-height: var(--beside-max); /* clear of the tab strip and the page counter */
    box-sizing: border-box;
    padding: 10px;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    gap: 8px;
    border-radius: 16px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    border: 0;
    background: transparent;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .sets {
    display: flex;
    gap: 2px;
    overflow-x: auto;
  }
  .sets button {
    min-height: 36px;
    padding: 0 10px;
    border-radius: 10px;
    white-space: nowrap;
    color: var(--slate);
  }
  .sets button[aria-selected="true"] {
    color: inherit;
    box-shadow: inset 0 -2px 0 var(--strata);
  }

  /* The pen case: each brush is shown by the mark it makes, in the current ink. */
  .case {
    margin: 0;
    padding: 0;
    list-style: none;
    overflow-y: auto;
    display: grid;
    gap: 2px;
  }
  .brush {
    width: 100%;
    min-height: 44px;
    display: grid;
    grid-template-columns: 84px 1fr;
    align-items: center;
    gap: 12px;
    padding: 0 10px;
    border-radius: 12px;
    text-align: left;
  }
  .brush[aria-pressed="true"] {
    background: var(--surface);
    box-shadow: inset 0 0 0 2px var(--strata);
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
  }
  .actions button {
    min-height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    background: var(--rule);
  }
</style>
