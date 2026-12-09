<script lang="ts">
  import { drawPage } from "$lib/doc/thumbs";
  import { DEFAULT_SETUP, type Setup } from "$lib/doc/paper";
  import { templates, type Template } from "$lib/doc/templates";

  let {
    selected,
    onpick,
    color = "#FFFFFF",
    size = [794, 1123],
    none,
  }: {
    selected: string | null;
    onpick: (id: string | null) => void;
    color?: string;
    /** The page the previews are drawn for (world units), so their shape matches it. */
    size?: [number, number];
    /** Label of an extra first card meaning "no choice of its own" (inherit). */
    none?: string;
  } = $props();

  /** A template preview: the ruling on a small page of `size`, as a 2x crop of its corner. */
  function preview(node: HTMLCanvasElement, args: { t: Template; color: string; size: [number, number] }) {
    const render = ({ t, color, size: [w, h] }: typeof args) => {
      const s: Setup = { ...DEFAULT_SETUP, paper: "custom", w, h, landscape: false, color, template: t.id };
      node.width = 112;
      node.height = Math.round((112 * h) / w);
      const scale = 224 / w;
      const stub = { get: (k: string) => (k === "template" ? t.id : k === "strokes" ? { toArray: () => [] } : undefined) };
      drawPage(node.getContext("2d")!, stub as never, s, scale);
    };
    render(args);
    return { update: render };
  }
</script>

<div class="templates">
  {#if none}
    <button class="tplcard" aria-pressed={selected === null} onclick={() => onpick(null)}>
      <span class="blank" style:aspect-ratio="{size[0]} / {size[1]}" aria-hidden="true">—</span>
      <span>{none}</span>
    </button>
  {/if}
  {#each templates() as t (t.id)}
    <button class="tplcard" aria-pressed={selected === t.id} onclick={() => onpick(t.id)}>
      <canvas use:preview={{ t, color, size }} aria-hidden="true"></canvas>
      <span>{t.label}</span>
    </button>
  {/each}
</div>

<style>
  .templates {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .tplcard {
    display: grid;
    justify-items: center;
    align-content: start;
    gap: 6px;
    min-height: 44px;
    padding: 6px;
    border: 1px solid transparent;
    border-radius: 12px;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .tplcard canvas,
  .blank {
    width: 112px;
    border: 1px solid var(--rule);
    border-radius: 3px;
    background: var(--paper);
  }
  .blank {
    display: grid;
    place-items: center;
    color: var(--slate);
  }
  .tplcard[aria-pressed="true"] {
    border-color: var(--strata);
    font-weight: 600;
  }
  .tplcard:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
