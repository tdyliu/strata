<script lang="ts">
  import { onMount } from "svelte";
  import type { Presence } from "$lib/collab";
  import type { InkEngine } from "$lib/ink/engine";
  import { fromWire, markGone, pointAlpha, type LaserMark, type LaserWire } from "$lib/ink/laser";

  // Laser marks: this device's (engine.laser) and collaborators' (their live cursor's `laser`).
  // Redrawn every frame while anything is fading, so pan and zoom need no extra wiring.
  let { engine, presence }: { engine: InkEngine; presence: Presence | null } = $props();

  let canvas: HTMLCanvasElement;
  let frame = 0;
  /** Collaborators' marks by client, and the wire object each was rebuilt from. */
  const remote = new Map<number, { wire: LaserWire; mark: LaserMark }>();

  function kick() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  // A collaborator's laser arrived or changed: rebuild it on this device's clock.
  $effect(() => {
    if (!presence) return;
    for (const c of presence.cursors()) {
      const w = (c as { laser?: LaserWire }).laser;
      if (!w || remote.get(c.client)?.wire === w) continue;
      remote.set(c.client, { wire: w, mark: fromWire(w, performance.now()) });
      kick();
    }
  });

  function stroke(ctx: CanvasRenderingContext2D, m: LaserMark, now: number, dpr: number) {
    const pts: [number, number, number][] = [];
    for (let i = 0; i < m.pts.length; i += 3) {
      const s = engine.pageToScreen(m.page, m.pts[i], m.pts[i + 1]);
      if (s) pts.push([s[0] * dpr, s[1] * dpr, pointAlpha(m, m.pts[i + 2], now)]);
    }
    if (!pts.length) return;
    const w = (m.style === "dot" ? 3 : 4) * dpr;
    const neon = m.look !== "solid";
    ctx.lineCap = ctx.lineJoin = "round";
    // Neon: a glow underneath, then a white core. Solid: the colour alone, a little wider.
    const passes: [number, string, number, number][] = neon
      ? [
          [0, m.color, w * 2.2, 10 * dpr],
          [1, "#FFFFFF", w * 0.6, 0],
        ]
      : [[2, m.color, w * 1.5, 0]];
    for (const [pass, colour, width, blur] of passes) {
      ctx.shadowColor = m.color;
      ctx.shadowBlur = blur;
      ctx.strokeStyle = colour;
      // Runs of points that have faded about the same go down as one path: overlapping round caps
      // at every segment would show as beads.
      let i = 1;
      while (i < pts.length) {
        const a = pts[i][2];
        let j = i;
        while (j + 1 < pts.length && Math.abs(pts[j + 1][2] - a) < 0.06) j++;
        if (a > 0) {
          ctx.globalAlpha = pass === 2 ? a : pass ? a * 0.9 : a * 0.75;
          ctx.lineWidth = width * (m.style === "trail" ? 0.35 + 0.65 * a : 1);
          ctx.beginPath();
          ctx.moveTo(pts[i - 1][0], pts[i - 1][1]);
          for (let k = i; k <= j; k++) ctx.lineTo(pts[k][0], pts[k][1]);
          ctx.stroke();
        }
        i = j + 1;
      }
    }
    // The tip: a bright dot while the mark is live.
    const [x, y, a] = pts[pts.length - 1];
    if (a > 0 && (m.style === "dot" || m.liftedAt === null)) {
      ctx.globalAlpha = a;
      ctx.shadowBlur = neon ? 14 * dpr : 0;
      ctx.fillStyle = m.color;
      ctx.beginPath();
      ctx.arc(x, y, (m.style === "dot" ? 7 : 4.5) * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      if (neon) {
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.arc(x, y, (m.style === "dot" ? 3 : 2) * dpr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
  }

  function draw() {
    frame = 0;
    const now = performance.now();
    const dpr = devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    const W = Math.round(r.width * dpr);
    const H = Math.round(r.height * dpr);
    if (canvas.width !== W || canvas.height !== H) Object.assign(canvas, { width: W, height: H });
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, W, H);
    let alive = engine.laser.tick(now);
    for (const m of engine.laser.marks) stroke(ctx, m, now, dpr);
    for (const [client, o] of remote) {
      if (markGone(o.mark, now)) {
        if (o.mark.liftedAt !== null) remote.delete(client);
        continue;
      }
      // A mark still being drawn whose updates stopped (they left, or the link dropped) fades too.
      if (o.mark.liftedAt === null && now - o.mark.pts[o.mark.pts.length - 1] > 1500) o.mark.liftedAt = now;
      stroke(ctx, o.mark, now, dpr);
      alive = true;
    }
    if (alive) kick();
  }

  onMount(() => {
    engine.onLaser = kick;
    return () => {
      engine.onLaser = undefined;
      cancelAnimationFrame(frame);
    };
  });
</script>

<canvas bind:this={canvas} class="laser" aria-hidden="true"></canvas>

<style>
  .laser {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
</style>
