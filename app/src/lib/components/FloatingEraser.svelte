<script lang="ts">
  // A button to keep under the other hand, for pens whose own erase gestures don't reach the app
  // (Apple Pencil in a browser: Safari keeps double-tap and squeeze for native apps).
  // Tap: switch to the eraser and back. Hold: erase while held, back to the pen on release.
  // Drag: move it; the spot is remembered.
  let { on, ontoggle }: { on: boolean; ontoggle: () => void } = $props();

  const KEY = "strata.eraserButton";
  const SIZE = 56;
  const HOLD_MS = 220;
  const SLOP = 8;

  const clamp = (v: number, max: number) => Math.min(Math.max(8, v), max - SIZE - 8);
  function load(): [number, number] {
    try {
      const [fx, fy] = JSON.parse(localStorage.getItem(KEY) ?? "null") as [number, number];
      if (Number.isFinite(fx) && Number.isFinite(fy)) return [fx, fy];
    } catch {}
    return [0.12, 0.82]; // bottom left beside the toolbar, under a right-handed writer's other hand
  }
  /** Position as fractions of the window, so it stays put when the iPad turns. */
  let at = $state(load());
  let w = $state(innerWidth);
  let h = $state(innerHeight);
  const left = $derived(clamp(at[0] * w, w));
  const top = $derived(clamp(at[1] * h, h));

  let press: { id: number; x: number; y: number; left: number; top: number; dragging: boolean; held: boolean; timer: number } | null = null;

  function down(e: PointerEvent) {
    if (press) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY, left, top, dragging: false, held: false, timer: 0 };
    // Held still: erase until it's let go (only if it wasn't already on, so release goes back to the pen).
    p.timer = window.setTimeout(() => {
      if (press !== p || p.dragging || on) return;
      p.held = true;
      ontoggle();
    }, HOLD_MS);
    press = p;
  }

  function move(e: PointerEvent) {
    const p = press;
    if (!p || e.pointerId !== p.id || p.held) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.dragging && Math.hypot(dx, dy) < SLOP) return;
    p.dragging = true;
    clearTimeout(p.timer);
    at = [clamp(p.left + dx, w) / w, clamp(p.top + dy, h) / h];
  }

  function up(e: PointerEvent) {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    press = null;
    clearTimeout(p.timer);
    if (p.dragging) localStorage.setItem(KEY, JSON.stringify(at));
    else if (p.held) {
      if (on) ontoggle(); // back to the pen
    } else if (e.type === "pointerup") ontoggle(); // a tap
  }
</script>

<svelte:window bind:innerWidth={w} bind:innerHeight={h} />

<button
  class="floating-eraser"
  class:on
  style:left="{left}px"
  style:top="{top}px"
  aria-label="Eraser"
  aria-pressed={on}
  title="Eraser: tap to switch, hold to erase while you write, drag to move"
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  onclick={(e) => e.detail === 0 && ontoggle()}
>
  <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M9 19 3.7 13.7a1.5 1.5 0 0 1 0-2.1l7.6-7.6a1.5 1.5 0 0 1 2.1 0l5.3 5.3a1.5 1.5 0 0 1 0 2.1L11 19Zm-2.5-8.5 7 7M9 19h11" /></svg>
</button>

<style>
  .floating-eraser {
    position: fixed;
    z-index: 5;
    width: 56px;
    height: 56px;
    display: grid;
    place-items: center;
    padding: 0;
    border-radius: 50%;
    border: 1px solid var(--rule);
    background: var(--film);
    backdrop-filter: blur(14px);
    box-shadow: var(--shadow);
    color: var(--graphite);
    cursor: grab;
    touch-action: none;
  }
  .floating-eraser.on {
    background: var(--strata);
    border-color: transparent;
    color: var(--paper);
  }
  .floating-eraser:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 3px;
  }
  svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
</style>
