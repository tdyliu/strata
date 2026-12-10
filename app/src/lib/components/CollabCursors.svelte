<script lang="ts">
  import type { CollabStore } from "$lib/collab";
  import type { InkEngine } from "$lib/ink/engine";
  import type { View } from "$lib/ink/camera";

  // `view` is passed only so cursors move with pan and zoom.
  let { store, tabId, engine, view }: { store: CollabStore; tabId: string; engine: InkEngine; view: View } = $props();

  const shown = $derived.by(() => {
    void view;
    return store.cursors(tabId).flatMap((c) => {
      const at = engine.pageToScreen(c.page, c.x, c.y);
      if (!at) return [];
      let path = "";
      if (c.stroke && c.stroke.length >= 4) {
        const pts: string[] = [];
        for (let i = 0; i < c.stroke.length; i += 2) {
          const s = engine.pageToScreen(c.page, c.stroke[i], c.stroke[i + 1]);
          if (s) pts.push(`${s[0].toFixed(1)},${s[1].toFixed(1)}`);
        }
        path = pts.join(" ");
      }
      return [{ ...c, at, path, width: Math.max(1, (c.size ?? 2) * view.scale) }];
    });
  });
</script>

{#if shown.length}
  <svg class="layer" aria-hidden="true">
    {#each shown as c (c.client)}
      {#if c.path}
        <polyline points={c.path} fill="none" stroke={c.color} stroke-width={c.width} stroke-linecap="round" stroke-linejoin="round" opacity="0.55" />
      {/if}
      <g transform={`translate(${c.at[0]} ${c.at[1]})`}>
        <path d="M0 0 L0 16 L4.5 12 L8 19 L10.5 18 L7 11 L13 11 Z" fill={c.color} stroke="#F6F7F4" stroke-width="1.2" />
        <text x="14" y="26" fill={c.color}>{c.name}</text>
      </g>
    {/each}
  </svg>
{/if}

<style>
  .layer {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    overflow: visible;
  }
  text {
    font-size: 12px;
    font-weight: 600;
    paint-order: stroke;
    stroke: #f6f7f4;
    stroke-width: 3px;
  }
</style>
