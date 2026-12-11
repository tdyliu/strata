<script lang="ts">
  import type { BrushDef } from "$lib/brush/def";
  import { theme } from "$lib/theme/apply.svelte";
  import { flipInk } from "$lib/ink/flip";
  import { STAMP_STRIDE, emitAll } from "$lib/brush/emitter";
  import { compile, type PressureSpec } from "$lib/ink/pressure";

  let {
    def,
    color,
    size,
    pressure,
    width = 36,
  }: { def: BrushDef; color: string; size: number; pressure: PressureSpec; width?: number } = $props();
  let canvas: HTMLCanvasElement;

  const W = $derived(width);
  const H = 22;
  // Parents pass these through getters on state that changes every frame while the view moves;
  // deriveds only notify when the value itself changes, so the sample isn't redrawn per frame.
  const bDef = $derived(def);
  // On dark chrome, ink shows as it would on a dark page (lightness flipped).
  const bColor = $derived(theme.dark ? flipInk(color) : color);
  const bSize = $derived(size);
  const bPressure = $derived(pressure);

  // Rasterise the real stamp stream (dabs, or capsules for ribbon brushes) with MAX coverage,
  // like the GPU path, so the button shows the mark the brush makes.
  $effect(() => {
    const dpr = devicePixelRatio || 1;
    const w = Math.round(W * dpr);
    const h = Math.round(H * dpr);
    canvas.width = w;
    canvas.height = h;
    const pts: number[] = [];
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      pts.push((3 + t * (W - 6)) * dpr, (H / 2 + Math.sin(t * Math.PI * 2) * 5) * dpr, Math.sin(t * Math.PI), t * 50, 0, i * 8);
    }
    const em = emitAll(bDef, Math.min(bSize, 10) * dpr, compile(bPressure), "sample", pts);
    const cov = new Float32Array(w * h);
    const s = em.stamps;
    for (let k = 0; k < em.count; k++) {
      const i = k * STAMP_STRIDE;
      const j = em.ribbon && k > 0 ? i - STAMP_STRIDE : i; // capsule from the previous node
      const [ax, ay, ar, aa] = [s[j], s[j + 1], Math.max(s[j + 2], 0.6), s[j + 3]];
      const [bx, by, br, ba] = [s[i], s[i + 1], Math.max(s[i + 2], 0.6), s[i + 3]];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const rmax = Math.max(ar, br) + 1;
      for (let y = Math.max(0, Math.floor(Math.min(ay, by) - rmax)); y < Math.min(h, Math.max(ay, by) + rmax); y++)
        for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - rmax)); x < Math.min(w, Math.max(ax, bx) + rmax); x++) {
          const px = x + 0.5, py = y + 0.5;
          const t = l2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
          const r = ar + (br - ar) * t;
          const soft = bDef.tip.hardness < 0.95 ? r * (1 - bDef.tip.hardness) : 0.5;
          const d = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
          const c = Math.min(1, Math.max(0, (r - d) / (2 * soft) + 0.5)) * (aa + (ba - aa) * t);
          if (c > cov[y * w + x]) cov[y * w + x] = c;
        }
    }
    // Erasers remove ink, so they are shown as a pale rub-out rather than as ink.
    const n = Number.parseInt((bDef.eraser ? "#B4BCBE" : bColor).slice(1), 16);
    const img = new ImageData(w, h);
    const g = bDef.grain.strength;
    for (let i = 0; i < cov.length; i++) {
      const grain = g ? 1 - g * 0.5 * ((((i * 2654435761) >>> 0) % 97) / 97) : 1;
      img.data.set([n >> 16, (n >> 8) & 255, n & 255, cov[i] * grain * bDef.opacity * 255], i * 4);
    }
    canvas.getContext("2d")!.putImageData(img, 0, 0);
  });
</script>

<canvas bind:this={canvas} style:width="{W}px" style:height="{H}px" aria-hidden="true"></canvas>
