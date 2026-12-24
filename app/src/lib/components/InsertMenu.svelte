<script lang="ts">
  import { fit } from "./fit";
  import { STICKY_COLORS } from "$lib/items/builtins";
  import type { ActiveCommand } from "$lib/plugins/store.svelte";

  let {
    onimages,
    onsticky,
    commands = [],
    oncommand,
    onclose,
  }: {
    onimages?: (files: File[]) => void;
    /** Absent until sticky notes are available. */
    onsticky?: (color: string) => void;
    /** Commands of plugins that are on. */
    commands?: ActiveCommand[];
    oncommand?: (c: ActiveCommand) => void;
    onclose: () => void;
  } = $props();

  let picker: HTMLInputElement;
  const names = ["Yellow", "Pink", "Blue", "Green"];
</script>

<svelte:window onkeydown={(e) => e.key === "Escape" && onclose()} />

<div class="panel" role="menu" aria-label="Insert" use:fit>
  <button role="menuitem" class="row" disabled={!onimages} onclick={() => picker.click()}>
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-5 4 4 2.5-2.5L20 17" /></svg>
    <span>Image</span>
  </button>
  <input
    bind:this={picker}
    type="file"
    accept="image/*"
    multiple
    hidden
    onchange={(e) => {
      const files = [...(e.currentTarget.files ?? [])];
      e.currentTarget.value = "";
      if (files.length) onimages?.(files);
    }}
  />
  <div class="row sticky" role="group" aria-label="Sticky note">
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 4h14v10l-6 6H5Z" /><path d="M13 20v-6h6" /></svg>
    <span>Sticky note</span>
    <span class="swatches">
      {#each STICKY_COLORS as c, i (c)}
        <button role="menuitem" class="swatch" style:background={c} aria-label="{names[i]} sticky note" title="{names[i]} sticky note" disabled={!onsticky} onclick={() => onsticky?.(c)}></button>
      {/each}
    </span>
  </div>
  {#if commands.length}
    <div class="plugins" role="group" aria-label="Plugins">
      <h3>Plugins</h3>
      {#each commands as c (`${c.plugin.manifest.id}/${c.command.id}`)}
        <button role="menuitem" class="row" onclick={() => oncommand?.(c)}>
          <span class="cmd">{c.command.label}<small>{c.plugin.manifest.name}</small></span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .plugins {
    display: grid;
    max-height: 40vh;
    overflow-y: auto;
    border-top: 1px solid var(--rule);
  }
  h3 {
    margin: 8px 10px 2px;
    font-size: 12px;
    font-weight: 500;
    color: var(--slate);
  }
  .cmd {
    display: grid;
    line-height: 1.25;
    overflow-wrap: anywhere;
  }
  small {
    font-size: 12px;
    color: var(--slate);
  }
  .panel {
    position: fixed;
    left: var(--beside-left);
    right: var(--beside-right);
    top: var(--beside-top);
    bottom: var(--beside-bottom);
    translate: var(--beside-shift);
    width: 300px;
    box-sizing: border-box;
    padding: 6px;
    display: grid;
    gap: 2px;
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
  .row {
    min-height: 48px;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 10px;
    border-radius: 10px;
    text-align: left;
  }
  button.row:hover {
    background: var(--hover, rgba(0, 0, 0, 0.05));
  }
  svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
    flex: none;
  }
  .swatches {
    margin-left: auto;
    display: flex;
    gap: 6px;
  }
  .swatch {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    border: 1px solid var(--rule);
  }
  @media (pointer: coarse) {
    .panel {
      width: 360px;
    }
    .swatch {
      width: 44px;
      height: 44px;
    }
  }
  .swatch:disabled {
    opacity: 0.35;
    cursor: default;
  }
</style>
