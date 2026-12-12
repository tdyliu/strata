<script lang="ts">
  import { keepScroll } from "./scroll";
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

  const MAX_QUICK = 12;
  // Open on the set that holds the active brush.
  let tab = $state(untrack(() => lib.sets.find((s) => s.brushes.some((b) => b.id === lib.active))?.id ?? lib.sets[0]?.id));
  const set = $derived(lib.sets.find((s) => s.id === tab) ?? lib.sets[0]);
  const full = $derived(lib.quick.length >= MAX_QUICK);

  /** Pinned brushes are the toolbar's quick slots. */
  function togglePin(id: string) {
    lib.quick = lib.quick.includes(id) ? lib.quick.filter((q) => q !== id) : [...lib.quick, id];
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

  <ul class="case" use:keepScroll={"brushes"}>
    {#each set?.brushes ?? [] as b (b.id)}
      {@const pinned = lib.quick.includes(b.id)}
      <li>
        <button class="brush" aria-pressed={b.id === lib.active} aria-label={b.def.name} onclick={() => (lib.active = b.id)}>
          <BrushSample def={b.def} {color} {size} {pressure} width={84} />
          <span>{b.def.name}</span>
        </button>
        <button
          class="pin"
          aria-pressed={pinned}
          aria-label="{pinned ? 'Unpin' : 'Pin'} {b.def.name} {pinned ? 'from' : 'to'} the toolbar"
          title={!pinned && full ? `The toolbar holds ${MAX_QUICK}: unpin one first` : pinned ? "Unpin from the toolbar" : "Pin to the toolbar"}
          disabled={!pinned && full}
          onclick={() => togglePin(b.id)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5Zm3 10v6" /></svg>
        </button>
      </li>
    {/each}
  </ul>

  <div class="actions">
    {#if onedit}
      <button onclick={() => onedit(lib.active)}>Edit</button>
    {/if}
    <button onclick={() => (lib.active = lib.duplicate(lib.active))}>Duplicate</button>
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
  li {
    display: grid;
    grid-template-columns: 1fr 44px;
    align-items: center;
  }
  .pin {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border-radius: 12px;
    color: var(--slate);
  }
  .pin[aria-pressed="true"] {
    color: var(--strata);
  }
  .pin svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .pin[aria-pressed="true"] svg {
    fill: currentColor;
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
