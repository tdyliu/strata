/**
 * Page templates are data, not drawing code: a few ruling features the page shader
 * (and the thumbnail drawer) know how to draw. Plugins add templates with `registerTemplate`.
 * All lengths are world units (1 unit = 1 CSS px at 100% zoom, 96 per inch).
 */
export interface Template {
  id: string;
  label: string;
  /** Horizontal rules every `every` units, starting `top` units from the page top. */
  rule?: { every: number; top: number };
  /** Square grid with this pitch. */
  grid?: number;
  /** Dot grid with this pitch. */
  dots?: number;
  /** A vertical margin line this far from the left edge (Cornell cue column). */
  margin?: number;
  /** A horizontal line this far from the bottom edge (Cornell summary). */
  footer?: number;
  /** Music staves: five lines `gap` apart, a new staff every `every`, from `top`. */
  staff?: { gap: number; every: number; top: number };
}

const registry = new Map<string, Template>();

/** Adds a template (replacing one with the same id); returns its unregister. Pages using a missing one show blank. */
export function registerTemplate(t: Template): () => void {
  registry.set(t.id, t);
  return () => void (registry.get(t.id) === t && registry.delete(t.id));
}

export function template(id: string | undefined): Template {
  return registry.get(id ?? "") ?? registry.get("blank")!;
}

export function templates(): Template[] {
  return [...registry.values()];
}

for (const t of [
  { id: "blank", label: "Blank" },
  { id: "lined", label: "Lined", rule: { every: 32, top: 96 } },
  { id: "grid", label: "Grid", grid: 24 },
  { id: "dots", label: "Dots", dots: 24 },
  { id: "cornell", label: "Cornell", rule: { every: 32, top: 96 }, margin: 240, footer: 192 },
  { id: "music", label: "Music", staff: { gap: 10, every: 96, top: 96 } },
] satisfies Template[])
  registerTemplate(t);

/** Ruling colour for a paper colour: blue-grey on light paper, lighter on dark paper. */
export function ruleColor(paper: string): string {
  const n = Number.parseInt(paper.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.5 ? "#8FA3B0" : "#5E7079";
}
