<script lang="ts">
  import { BRUSHES, StampEmitter, type BrushId } from "$lib/ink/brushes";
  import { compile, type PressureSpec } from "$lib/ink/pressure";

  let {
    brush,
    color,
    size,
    pressure,
  }: { brush: BrushId; color: string; size: number; pressure: PressureSpec } = $props();
  let canvas: HTMLCanvasElement;

  const W = 36;
  const H = 22;

  // Rasterise the real stamp stream with MAX coverage, like the GPU path, so the
  // button shows exactly the mark the brush makes.
  $effect(() => {
    const dpr = devicePixelRatio || 1;
    const w = Math.round(W * dpr);
    const h = Math.round(H * dpr);
    canvas.width = w;
    canvas.height = h;
    const b = BRUSHES[brush];
    const em = new StampEmitter(b, Math.min(size, 10) * dpr, compile(pressure));
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const p = Math.sin(t * Math.PI); // press in, lift out
      em.add((3 + t * (W - 6)) * dpr, (H / 2 + Math.sin(t * Math.PI * 2) * 5) * dpr, p, t * 50, 0);
    }
    const cov = new Float32Array(w * h);
    const s = em.stamps;
    for (let i = 0; i < em.count * 4; i += 4) {
      const [cx, cy, r, a] = [s[i], s[i + 1], Math.max(s[i + 2], 0.6), s[i + 3]];
      for (let y = Math.max(0, Math.floor(cy - r - 1)); y < Math.min(h, cy + r + 1); y++)
        for (let x = Math.max(0, Math.floor(cx - r - 1)); x < Math.min(w, cx + r + 1); x++) {
          const c = Math.min(1, Math.max(0, r - Math.hypot(x + 0.5 - cx, y + 0.5 - cy) + 0.5)) * a;
          if (c > cov[y * w + x]) cov[y * w + x] = c;
        }
    }
    const n = Number.parseInt(color.slice(1), 16);
    const img = new ImageData(w, h);
    for (let i = 0; i < cov.length; i++) {
      const grain = b.grain ? 1 - b.grain * 0.5 * ((((i * 2654435761) >>> 0) % 97) / 97) : 1;
      img.data.set([n >> 16, (n >> 8) & 255, n & 255, cov[i] * grain * b.opacity * 255], i * 4);
    }
    canvas.getContext("2d")!.putImageData(img, 0, 0);
  });
</script>

<canvas bind:this={canvas} style:width="{W}px" style:height="{H}px" aria-hidden="true"></canvas>
