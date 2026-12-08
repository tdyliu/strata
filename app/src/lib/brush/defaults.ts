import { normalize, type BrushDef } from "./def";

const LINEAR = { kind: "exp", k: 0 } as const;
const byPressure = (min: number) => ({ input: "pressure", curve: LINEAR, min });

/** The three v0.3 brushes, rebuilt as BrushDefs. Strokes saved with brush "pen" | "pencil" | "marker" use these. */
export const LEGACY: Record<"pen" | "pencil" | "marker", BrushDef> = {
  pen: normalize({ v: 1, name: "Pen", spacing: 0.08, dynamics: { size: byPressure(0.2) } })!,
  pencil: normalize({
    v: 1,
    name: "Pencil",
    spacing: 0.12,
    tiltWiden: 0.8,
    grain: { strength: 0.55, mode: "moving", scale: 1 },
    dynamics: { size: byPressure(0.7), opacity: byPressure(0.2) },
  })!,
  marker: normalize({ v: 1, name: "Marker", spacing: 0.08, opacity: 0.5, blend: "multiply" })!,
};
