import { compile, type PressureSpec } from "$lib/ink/pressure";

/** Plot geometry for a square curve graph: x right, y up, `pad` px inset. */
export function plotFrame(size: number, pad: number) {
  const span = size - pad * 2;
  return {
    toPx: (x: number, y: number) => [pad + x * span, size - pad - y * span] as const,
    fromPx: (px: number, py: number) => [(px - pad) / span, (size - pad - py) / span] as const,
  };
}

/** SVG path data for a pressure spec. */
export function curvePath(spec: PressureSpec, size: number, pad = 0, steps = 48): string {
  const f = compile(spec);
  const { toPx } = plotFrame(size, pad);
  let d = "";
  for (let i = 0; i <= steps; i++) {
    const [px, py] = toPx(i / steps, f(i / steps));
    d += `${i ? "L" : "M"}${px.toFixed(2)} ${py.toFixed(2)}`;
  }
  return d;
}
