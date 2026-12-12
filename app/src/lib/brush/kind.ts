import type { BrushDef } from "./def";

export type BrushKind = "pen" | "fineliner" | "ballpoint" | "fountain" | "pencil" | "marker" | "highlighter" | "airbrush" | "watercolour" | "chalk" | "eraser";

const BY_BASE: Record<string, BrushKind> = {
  pen: "pen", fineliner: "fineliner", ballpoint: "ballpoint", fountain: "fountain", marker: "marker",
  highlighter: "highlighter", airbrush: "airbrush", watercolour: "watercolour", chalk: "chalk",
  eraser: "eraser", "eraser-stroke": "eraser", pencil: "pencil",
};

/** Which tool a brush looks like: from the built-in it was made from, else from how it draws. */
export function brushKind(def: BrushDef, base?: string): BrushKind {
  if (def.eraser) return "eraser";
  if (base) {
    if (base.startsWith("pencil")) return "pencil";
    if (BY_BASE[base]) return BY_BASE[base];
  }
  const name = def.name.toLowerCase();
  for (const k of Object.values(BY_BASE)) if (name.includes(k)) return k;
  if (def.grain && def.grain.strength >= 0.5) return "pencil";
  if (def.blend === "multiply") return (def.opacity ?? 1) < 0.5 ? "highlighter" : "marker";
  if (def.buildup) return (def.tip?.hardness ?? 1) < 0.2 ? "airbrush" : "watercolour";
  return "pen";
}

/** Colour a brush starts with before it has one of its own. */
export function kindColor(kind: BrushKind): string | undefined {
  return kind === "highlighter" ? "#F2D43A" : undefined;
}
