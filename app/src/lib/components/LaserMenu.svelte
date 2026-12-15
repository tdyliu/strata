<script lang="ts">
  import { fit } from "./fit";
  import { LASER_COLORS, LASER_LOOKS, LASER_STYLES, type LaserLook, type LaserStyle } from "$lib/ink/laser";

  let {
    style,
    look,
    color,
    onstyle,
    onlook,
    oncolor,
    onclose,
  }: {
    style: LaserStyle;
    look: LaserLook;
    color: string;
    onstyle: (s: LaserStyle) => void;
    onlook: (l: LaserLook) => void;
    oncolor: (c: string) => void;
    onclose: () => void;
  } = $props();

  const names = ["Red", "Green", "Blue", "Pink", "Amber"];
</script>

<svelte:window onkeydown={(e) => e.key === "Escape" && onclose()} />

<div class="panel" role="menu" aria-label="Laser pointer" use:fit>
  {#each LASER_STYLES as st (st.id)}
    <button role="menuitemradio" class="row" aria-checked={style === st.id} onclick={() => onstyle(st.id)}>
      <svg viewBox="0 0 40 24" width="40" height="24" aria-hidden="true" style:--c={color}>
        {#if st.id === "trail"}
          <path class="glow" d="M4 18c8-1 14-12 24-12" opacity="0.35" /><path class="glow" d="M16 12c4-4 8-6 12-6" /><circle cx="30" cy="6" r="3" />
        {:else if st.id === "ink"}
          <path class="glow" d="M6 16c4-10 24-10 28-2s-20 8-24 2" />
        {:else}
          <path class="glow" d="M22 10l6-4" opacity="0.4" /><circle cx="30" cy="6" r="4.5" />
        {/if}
      </svg>
      <span>{st.label}</span>
    </button>
  {/each}
  <div class="row" role="group" aria-label="Laser look">
    <span>Look</span>
    <span class="looks">
      {#each LASER_LOOKS as l (l.id)}
        <button role="menuitemradio" class="look" aria-checked={look === l.id} onclick={() => onlook(l.id)}>
          <svg viewBox="0 0 36 12" width="36" height="12" aria-hidden="true" style:--c={color}>
            {#if l.id === "neon"}
              <path class="halo" d="M4 6h28" /><path class="core" d="M4 6h28" />
            {:else}
              <path d="M4 6h28" />
            {/if}
          </svg>
          {l.label}
        </button>
      {/each}
    </span>
  </div>
  <div class="row" role="group" aria-label="Laser colour">
    <span>Colour</span>
    <span class="swatches">
      {#each LASER_COLORS as c, i (c)}
        <button role="menuitemradio" class="swatch" aria-checked={color === c} style:background={c} aria-label={names[i]} title={names[i]} onclick={() => oncolor(c)}></button>
      {/each}
    </span>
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
  button.row[aria-checked="true"] {
    background: var(--hover, rgba(0, 0, 0, 0.05));
    box-shadow: inset 0 0 0 1px var(--rule);
  }
  svg {
    flex: none;
    fill: var(--c);
    stroke: var(--c);
    stroke-width: 3;
    stroke-linecap: round;
  }
  svg path {
    fill: none;
  }
  .looks {
    margin-left: auto;
    display: flex;
    gap: 6px;
  }
  .look {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 10px;
    border-radius: 10px;
    box-shadow: inset 0 0 0 1px var(--rule);
  }
  .look[aria-checked="true"] {
    box-shadow: inset 0 0 0 2px var(--graphite);
  }
  .look svg {
    stroke-width: 4;
  }
  .look .halo {
    stroke-width: 7;
    opacity: 0.45;
  }
  .look .core {
    stroke: #fff;
    stroke-width: 2;
  }
  .swatches {
    margin-left: auto;
    display: flex;
    gap: 6px;
  }
  .swatch {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    border: 1px solid var(--rule);
  }
  .swatch[aria-checked="true"] {
    outline: 2px solid var(--graphite);
    outline-offset: 2px;
  }
  @media (pointer: coarse) {
    .panel {
      width: 340px;
    }
    .swatch {
      width: 40px;
      height: 40px;
    }
  }
</style>
