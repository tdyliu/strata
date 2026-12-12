<script lang="ts">
  import { fit } from "./fit";
  type Kind = "pages" | "canvas";
  /**
   * New note, as a split button: the main part makes the default kind; the arrow, a long press
   * or Alt+Down offers Pages or Canvas.
   */
  let {
    kind,
    onnew,
    compact = false,
    extras = [],
  }: {
    kind: Kind;
    onnew: (kind: Kind) => void;
    compact?: boolean;
    /** More ways to start a note (Import, Join), under the kinds: label, hint, action. */
    extras?: [string, string, () => void][];
  } = $props();

  const HOLD_MS = 500;
  let open = $state(false);
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let menuEl: HTMLDivElement | undefined = $state();
  let root: HTMLDivElement | undefined = $state();

  const OPTIONS: [Kind, string, string][] = [
    ["pages", "Pages", "Sheets of paper, one after another"],
    ["canvas", "Canvas", "One space with no edges"],
  ];

  function show() {
    open = true;
    queueMicrotask(() => menuEl?.querySelector<HTMLButtonElement>(`[data-kind="${kind}"]`)?.focus());
  }
  function pick(k: Kind) {
    open = false;
    onnew(k);
  }
  function down() {
    held = false;
    timer = setTimeout(() => ((held = true), show()), HOLD_MS);
  }
  const cancel = () => clearTimeout(timer);

  function menuKeys(e: KeyboardEvent) {
    const items = [...(menuEl?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") (e.stopPropagation(), (open = false), root?.querySelector<HTMLButtonElement>("button")?.focus());
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    }
  }
</script>

<svelte:window onpointerdown={(e) => open && !root?.contains(e.target as Node) && (open = false)} />

<div class="split" class:compact bind:this={root} onfocusout={(e) => open && !root?.contains(e.relatedTarget as Node) && (open = false)}>
  <button
    class="main"
    aria-label={compact ? "New note" : undefined}
    title="New note (Ctrl+N)"
    onpointerdown={down}
    onpointerup={cancel}
    onpointerleave={cancel}
    oncontextmenu={(e) => e.preventDefault()}
    onclick={() => (held ? (held = false) : onnew(kind))}
    onkeydown={(e) => e.altKey && e.key === "ArrowDown" && (e.preventDefault(), show())}
  >
    {#if compact}<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{:else}New note{/if}
  </button>
  <button class="arrow" aria-label="More new note options" aria-haspopup="menu" aria-expanded={open} onclick={() => (open ? (open = false) : show())}>
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
  </button>
  {#if open}
    <div class="menu" role="menu" use:fit tabindex="-1" bind:this={menuEl} onkeydown={menuKeys}>
      {#each OPTIONS as [k, label, hint] (k)}
        <button role="menuitem" data-kind={k} onclick={() => pick(k)}>
          <span>{label}{k === kind ? " (default)" : ""}</span>
          <small>{hint}</small>
        </button>
      {/each}
      {#if extras.length}<hr />{/if}
      {#each extras as [label, hint, run] (label)}
        <button role="menuitem" onclick={() => ((open = false), run())}>
          <span>{label}</span>
          <small>{hint}</small>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .split {
    position: relative;
    display: inline-flex;
  }
  button {
    min-height: 44px;
    border: none;
    font: inherit;
    cursor: pointer;
  }
  .main,
  .arrow {
    background: var(--strata);
    color: var(--on-strata);
  }
  .main {
    padding: 0 14px;
    border-radius: 12px 0 0 12px;
    font-weight: 600;
    touch-action: none;
    -webkit-touch-callout: none;
    user-select: none;
  }
  .arrow {
    padding: 0 8px;
    border-radius: 0 12px 12px 0;
    border-left: 1px solid rgb(var(--shade-rgb) / 0.25);
  }
  .compact .main,
  .compact .arrow {
    background: transparent;
    color: var(--graphite);
  }
  .compact .menu {
    right: auto;
    left: 0;
  }
  .compact .main {
    min-width: 44px;
    padding: 0 8px;
  }
  .compact .arrow {
    min-width: 44px;
    padding: 0 4px;
    border-left: none;
  }
  svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
    display: block;
  }
  .menu {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    z-index: 60;
    display: flex;
    flex-direction: column;
    min-width: 240px;
    padding: 4px;
    background: var(--surface);
    border: 1px solid var(--rule);
    border-radius: 8px;
    box-shadow: 0 6px 20px rgb(var(--shade-rgb) / 0.18);
  }
  .menu hr {
    margin: 4px 8px;
    border: 0;
    border-top: 1px solid var(--rule);
  }
  .menu button {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    padding: 6px 12px;
    border-radius: 6px;
    background: transparent;
    color: var(--graphite);
    text-align: left;
  }
  .menu button:hover,
  .menu button:focus-visible {
    background: var(--film);
  }
  small {
    color: var(--slate);
    font-size: 12px;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
