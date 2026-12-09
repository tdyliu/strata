<script lang="ts">
  import type { TextStyle } from "$lib/doc/items";

  let {
    style = $bindable(),
    sticky,
    current,
    x,
    y,
    onchange,
  }: { style: TextStyle; sticky: boolean; current: string; x: number; y: number; onchange: () => void } = $props();

  const fonts: { id: TextStyle["font"]; label: string }[] = [
    { id: "sans", label: "Sans" },
    { id: "serif", label: "Serif" },
    { id: "mono", label: "Mono" },
  ];
  const aligns: TextStyle["align"][] = ["left", "center", "right"];
  const SIZES = [10, 12, 14, 16, 20, 24, 32, 40, 56, 72];

  let bar: HTMLDivElement;
  let barH = $state(48);
  let barW = $state(400);
  /** Stays above the box, inside the window and above an on-screen keyboard. */
  const pos = $derived.by(() => {
    const vv = typeof visualViewport !== "undefined" && visualViewport ? visualViewport : { width: innerWidth, height: innerHeight, offsetTop: 0 };
    const top = Math.min(Math.max(8, y - barH - 14), vv.offsetTop + vv.height - barH - 8);
    const left = Math.min(Math.max(8, x - barW / 2), innerWidth - barW - 8);
    return { top, left };
  });

  function set(patch: Partial<TextStyle>) {
    style = { ...style, ...patch };
    onchange();
  }
  function step(dir: 1 | -1) {
    const i = SIZES.findIndex((s) => s >= style.size);
    const at = i < 0 ? SIZES.length - 1 : i;
    set({ size: SIZES[Math.min(SIZES.length - 1, Math.max(0, SIZES[at] === style.size || dir < 0 ? at + dir : at))] });
  }
  // Buttons keep the text field focused, so the caret stays where it was.
  const keep = (e: PointerEvent) => e.preventDefault();
</script>

<div class="bar" role="toolbar" aria-label="Text style" bind:this={bar} bind:offsetHeight={barH} bind:offsetWidth={barW} style:top="{pos.top}px" style:left="{pos.left}px">
  {#if !sticky}
    <div class="seg" role="group" aria-label="Font">
      {#each fonts as f (f.id)}
        <button onpointerdown={keep} aria-pressed={style.font === f.id} class="font-{f.id}" onclick={() => set({ font: f.id })}>{f.label}</button>
      {/each}
    </div>
  {/if}
  <div class="seg" role="group" aria-label="Size">
    <button onpointerdown={keep} aria-label="Smaller text" title="Smaller" onclick={() => step(-1)}>
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 12h12" /></svg>
    </button>
    <span class="size" aria-live="polite">{style.size}</span>
    <button onpointerdown={keep} aria-label="Larger text" title="Larger" onclick={() => step(1)}>
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 12h12M12 6v12" /></svg>
    </button>
  </div>
  <button
    onpointerdown={keep}
    class="color"
    aria-label="Use the current colour"
    title="Use the current colour"
    disabled={style.color.toLowerCase() === current.toLowerCase()}
    onclick={() => set({ color: current })}
  >
    <span class="chip" style:background={style.color}></span>
    {#if style.color.toLowerCase() !== current.toLowerCase()}<span class="chip next" style:background={current}></span>{/if}
  </button>
  {#if !sticky}
    <div class="seg" role="group" aria-label="Alignment">
      {#each aligns as a (a)}
        <button onpointerdown={keep} aria-pressed={style.align === a} aria-label="Align {a}" title="Align {a}" onclick={() => set({ align: a })}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d={a === "left" ? "M5 7h14M5 11h9M5 15h14M5 19h9" : a === "center" ? "M5 7h14M7.5 11h9M5 15h14M7.5 19h9" : "M5 7h14M10 11h9M5 15h14M10 19h9"} />
          </svg>
        </button>
      {/each}
    </div>
    <div class="seg" role="group" aria-label="Emphasis">
      <button onpointerdown={keep} aria-pressed={style.bold} aria-label="Bold" title="Bold" class="b" onclick={() => set({ bold: !style.bold })}>B</button>
      <button onpointerdown={keep} aria-pressed={style.italic} aria-label="Italic" title="Italic" class="i" onclick={() => set({ italic: !style.italic })}>I</button>
    </div>
  {/if}
</div>

<style>
  .bar {
    position: fixed;
    z-index: 31;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px;
    border-radius: 14px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
    white-space: nowrap;
  }
  .seg {
    display: flex;
    align-items: center;
  }
  .seg + .seg,
  .seg + .color,
  .color + .seg {
    border-left: 1px solid var(--rule);
    padding-left: 6px;
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    border: 0;
    background: transparent;
    min-width: 36px;
    height: 36px;
    padding: 0 8px;
    border-radius: 9px;
  }
  button[aria-pressed="true"] {
    background: color-mix(in srgb, var(--strata) 16%, transparent);
    color: var(--strata);
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 1px;
  }
  @media (pointer: coarse) {
    button {
      min-width: 44px;
      height: 44px;
    }
  }
  .font-sans {
    font-family: "Strata Sans", sans-serif;
  }
  .font-serif {
    font-family: "Strata Serif", serif;
  }
  .font-mono {
    font-family: "Strata Mono", monospace;
  }
  .b {
    font-weight: 700;
  }
  .i {
    font-style: italic;
    font-family: "Strata Serif", serif;
  }
  .size {
    min-width: 2ch;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .color {
    display: flex;
    align-items: center;
    gap: 3px;
  }
  .color:disabled {
    cursor: default;
  }
  .chip {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 1px solid rgba(0, 0, 0, 0.15);
  }
  .chip.next {
    width: 12px;
    height: 12px;
  }
  svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
  }
</style>
