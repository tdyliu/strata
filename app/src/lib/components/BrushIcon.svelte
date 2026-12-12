<script lang="ts">
  import type { BrushKind } from "$lib/brush/kind";

  /** An upright tool, tip in its ink, like a pen tray. The body is the toolbar's own neutral. */
  let { kind, color, active = false }: { kind: BrushKind; color: string; active?: boolean } = $props();
</script>

<svg class="icon" class:active viewBox="4 1 16 16" width="24" height="24" aria-hidden="true" style:--ink={color}>
  {#if kind === "eraser"}
    <rect class="body" x="6" y="12" width="12" height="27" rx="2.5" />
    <rect class="rubber" x="6" y="4" width="12" height="10" rx="2.5" />
  {:else if kind === "pencil"}
    <rect class="body" x="7" y="16" width="10" height="23" rx="1.5" />
    <path class="wood" d="M7 16 12 4l5 12Z" />
    <path class="tip" d="M10.3 8 12 4l1.7 4Z" />
  {:else if kind === "marker" || kind === "highlighter"}
    <rect class="body" x="6" y="15" width="12" height="24" rx="3" />
    <path class="collar" d="M8 15V11h8v4" />
    <path class="tip" d={kind === "highlighter" ? "M9 11V6l6-3v8Z" : "M9 11V5.5a3 3 0 0 1 6 0V11Z"} />
  {:else if kind === "fountain"}
    <rect class="body" x="7" y="17" width="10" height="22" rx="3" />
    <path class="tip" d="M8 17c0-5 2-9 4-13 2 4 4 8 4 13Z" />
    <path class="slit" d="M12 7v6" />
  {:else if kind === "airbrush"}
    <rect class="body" x="7" y="14" width="10" height="25" rx="3" />
    <path class="collar" d="M9 14l1.5-5h3L15 14" />
    <circle class="tip" cx="9" cy="4" r="1" /><circle class="tip" cx="12" cy="3" r="1.2" /><circle class="tip" cx="15" cy="4.5" r="0.9" />
  {:else if kind === "watercolour"}
    <rect class="body" x="9" y="20" width="6" height="19" rx="2" />
    <path class="collar" d="M8.5 20v-4h7v4" />
    <path class="tip" d="M8.5 16C8.5 11 10 7 12 3c2 4 3.5 8 3.5 13Z" />
  {:else if kind === "chalk"}
    <rect class="tip" x="7.5" y="6" width="9" height="33" rx="2" />
    <path class="slit" d="M7.5 6l3-2 3 1.5 3-1" />
  {:else}
    <!-- pen, fineliner, ballpoint -->
    <rect class="body" x="7" y="15" width="10" height="24" rx="3" />
    <path class="collar" d="M7.5 15 11 {kind === 'fineliner' ? 7 : 6}h2l3.5 9" />
    <path class="tip" d={kind === "fineliner" ? "M11.4 7V2h1.2v5Z" : "M11 6 12 2.5 13 6Z"} />
  {/if}
</svg>

<style>
  .icon {
    display: block;
    overflow: hidden; /* only the nib shows */
    transition: translate var(--t-fast, 150ms) var(--ease, ease-out);
  }
  /* The chosen tool rises out of the tray. */
  .icon.active {
    translate: 0 -3px;
  }
  .body,
  .collar,
  .rubber,
  .wood {
    fill: var(--surface);
    stroke: var(--slate);
    stroke-width: 1.2;
    stroke-linejoin: round;
  }
  .collar {
    fill: var(--ink);
  }
  .rubber {
    fill: var(--rule);
  }
  .wood {
    fill: #e6c89c;
  }
  .tip {
    fill: var(--ink);
    stroke: rgb(var(--shade-rgb) / 0.35);
    stroke-width: 0.8;
  }
  .slit {
    fill: none;
    stroke: var(--surface);
    stroke-width: 1;
    stroke-linecap: round;
  }
  @media (prefers-reduced-motion: reduce) {
    .icon {
      transition: none;
    }
  }
</style>
