<script lang="ts">
  import { toScreen, toWorld } from "$lib/ink/camera";
  import type { EngineState, InkEngine } from "$lib/ink/engine";
  import { handles, moveHandle, type ShapeSpec, type Vec2 } from "$lib/ink/shapes";

  let { engine, s }: { engine: InkEngine; s: EngineState } = $props();

  const origin = $derived(s.shape ? engine.shapeOrigin() : null);
  const points = $derived(
    s.shape && origin ? handles(s.shape.spec).map(([x, y]) => toScreen(s.view, x + origin[0], y + origin[1])) : [],
  );
  const labels: Record<ShapeSpec["kind"], string[]> = {
    line: ["Start", "End"],
    arc: ["Start", "Middle", "End"],
    circle: ["Centre", "Radius"],
    ellipse: ["Centre", "Width", "Height"],
    rect: ["Corner", "Corner", "Corner", "Corner", "Rotate"],
    polygon: [],
  };

  let drag: { i: number; spec: ShapeSpec } | null = null;

  function local(e: PointerEvent): Vec2 {
    const r = engine.canvas.getBoundingClientRect();
    const [x, y] = toWorld(s.view, e.clientX - r.left, e.clientY - r.top);
    return [x - origin![0], y - origin![1]];
  }

  function down(e: PointerEvent, i: number) {
    if (!s.shape) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    drag = { i, spec: s.shape.spec };
  }

  function move(e: PointerEvent) {
    if (!drag || !s.shape) return;
    drag.spec = moveHandle(s.shape.spec, drag.i, local(e));
    engine.previewShape(drag.spec);
  }

  function up() {
    if (!drag) return;
    engine.commitShape(drag.spec);
    drag = null;
  }
</script>

{#if s.shape}
  <div class="handles" class:drawing={s.drawing}>
    {#each points as [x, y], i (i)}
      <button
        class="handle"
        class:rotate={s.shape.spec.kind === "rect" && i === 4}
        style:left="{x}px"
        style:top="{y}px"
        aria-label="{labels[s.shape.spec.kind][i] ?? `Point ${i + 1}`} handle"
        onpointerdown={(e) => down(e, i)}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={up}
      ></button>
    {/each}
  </div>
{/if}

<style>
  .handles {
    position: fixed;
    inset: 0;
    pointer-events: none;
  }
  .handles.drawing {
    opacity: 0.25;
  }
  .handle {
    position: absolute;
    width: 44px;
    height: 44px;
    margin: -22px 0 0 -22px;
    padding: 0;
    border: 0;
    background: none;
    pointer-events: auto;
    touch-action: none;
    cursor: grab;
  }
  .handle::after {
    content: "";
    position: absolute;
    inset: 16px;
    border-radius: 50%;
    border: 2px solid var(--strata);
    background: white;
    box-shadow: 0 1px 4px rgb(var(--shade-rgb) / 0.25);
  }
  .handle.rotate::after {
    background: var(--strata);
  }
  .handle:focus-visible::after {
    outline: 2px solid var(--strata);
    outline-offset: 3px;
  }
</style>
