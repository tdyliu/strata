/** Page setup and the stacked page layout. World units: 1 = 1 CSS px at 100%, 96 per inch. */

export type PaperKind = "a4" | "letter" | "a5" | "custom" | "infinite" | "endless";

export interface Setup {
  paper: PaperKind;
  /** Portrait size for "custom"; ignored otherwise. */
  w: number;
  h: number;
  landscape: boolean;
  /** Paper colour, "#RRGGBB". */
  color: string;
  /** Template id for new pages. Each page stores its own. */
  template: string;
  /** Paper texture id (doc/textures.ts); absent = flat colour. Older versions ignore it and show the tint. */
  texture?: string;
}

export const SIZES: Record<"a4" | "letter" | "a5", [number, number]> = {
  a4: [794, 1123],
  letter: [816, 1056],
  a5: [559, 794],
};

export const PAPER_LABELS: Record<PaperKind, string> = {
  a4: "A4",
  letter: "Letter",
  a5: "A5",
  custom: "Custom",
  infinite: "Infinite canvas",
  endless: "Endless scroll",
};

/** "None" is plain white: the paper dark pages flip in dark theme. */
export const PAPER_COLORS = [
  ["#FFFFFF", "None"],
  ["#FAF8F3", "Off-white"],
  ["#F6F7F4", "Drafting film"],
  ["#F4EEDC", "Cream"],
  ["#FBF3C4", "Legal yellow"],
  ["#E3EEF7", "Pale blue"],
  ["#E5F1E4", "Pale green"],
  ["#F8E6EA", "Pink"],
  ["#E6E8E8", "Grey"],
  ["#D8C3A5", "Kraft brown"],
  ["#22282A", "Dark"],
] as const;

/** Notes from before page setup existed were all infinite canvases. */
export const LEGACY_SETUP: Setup = { paper: "infinite", w: 794, h: 1123, landscape: false, color: "#F6F7F4", template: "blank" };
export const DEFAULT_SETUP: Setup = { ...LEGACY_SETUP, paper: "a4", color: "#FFFFFF" };

/** Space between stacked pages. */
export const GAP = 32;
/** An endless page keeps this much room below the lowest ink. */
export const ENDLESS_SLACK = 800;
/** Stand-in for "unbounded" that stays exact in float32 shader maths near the origin. */
const FAR = 1e7;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const unbounded = (s: Setup) => s.paper === "infinite";

/** Width and height of one page, before endless growth. */
export function pageSize(s: Setup): [number, number] {
  const [w, h] = s.paper === "custom" ? [s.w, s.h] : s.paper in SIZES ? SIZES[s.paper as keyof typeof SIZES] : SIZES.a4;
  return s.landscape && s.paper !== "endless" ? [h, w] : [w, h];
}

/**
 * Page rectangles, stacked top to bottom from the origin. An infinite canvas is one page
 * covering everything; an endless page is one page that grows with its lowest ink (`bottom`).
 */
export function layout(s: Setup, count: number, bottom = 0): Rect[] {
  if (unbounded(s)) return [{ x: -FAR, y: -FAR, w: 2 * FAR, h: 2 * FAR }];
  const [w, h] = pageSize(s);
  if (s.paper === "endless") return [{ x: 0, y: 0, w, h: Math.max(h, bottom + ENDLESS_SLACK) }];
  return Array.from({ length: count }, (_, i) => ({ x: 0, y: i * (h + GAP), w, h }));
}

/** A page's own size, valid range as for custom paper. */
const ownSize = (v: unknown) => typeof v === "number" && v >= 50 && v <= 20000;

/**
 * The size a page shows at: its own `w`/`h` (pages with a background carry them), swapped when
 * rotated a quarter turn; otherwise the setup's page size.
 */
export function pageSizeOf(s: Setup, page: { get(k: string): unknown }): [number, number] {
  const w = page.get("w");
  const h = page.get("h");
  if (!ownSize(w) || !ownSize(h)) return pageSize(s);
  const r = page.get("rotate");
  return r === 90 || r === 270 ? [h as number, w as number] : [w as number, h as number];
}

/**
 * How a reader lays pages out on screen: a device preference, never stored in the note (strokes are
 * page-local, so any arrangement shows the same ink).
 * - flow: pages run down the screen or across it.
 * - spread: one page at a time, two side by side with a gap, or two touching like an open book.
 */
export interface Arrange {
  flow: "vertical" | "horizontal";
  spread: "single" | "double" | "book";
}
export const DEFAULT_ARRANGE: Arrange = { flow: "vertical", spread: "single" };

/** The pages shown together with page i: itself, or its pair (pages 1-2, 3-4, …). */
export function spreadOf(i: number, a: Arrange, count: number): number[] {
  if (a.spread === "single") return [i];
  const first = i - (i % 2);
  return first + 1 < count ? [first, first + 1] : [first];
}

/** The rectangle around several pages. */
export function union(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

/**
 * Page rectangles for pages of their own sizes, arranged as `a` says: spreads stacked top to bottom
 * (centred across) or left to right (centred down), so narrow and wide pages line up. Infinite and
 * endless paper are laid out as by `layout`.
 */
export function layoutPages(s: Setup, sizes: [number, number][], bottom = 0, a: Arrange = DEFAULT_ARRANGE): Rect[] {
  if (unbounded(s) || s.paper === "endless") return layout(s, sizes.length, bottom);
  const inner = a.spread === "book" ? 0 : GAP;
  const between = a.spread === "single" ? GAP : 2 * GAP;
  const spreads: number[][] = [];
  for (let i = 0; i < sizes.length; i += a.spread === "single" ? 1 : 2) spreads.push(spreadOf(i, a, sizes.length));
  // Each spread's size: its pages side by side.
  const dims = spreads.map((sp) => [sp.reduce((w, i) => w + sizes[i][0], 0) + inner * (sp.length - 1), Math.max(...sp.map((i) => sizes[i][1]))]);
  const across = Math.max(0, ...dims.map(([w, h]) => (a.flow === "vertical" ? w : h)));
  const rects: Rect[] = [];
  let along = 0;
  spreads.forEach((sp, k) => {
    const [sw, sh] = dims[k];
    let x = a.flow === "vertical" ? (across - sw) / 2 : along;
    const top = a.flow === "vertical" ? along : (across - sh) / 2;
    for (const i of sp) {
      const [w, h] = sizes[i];
      rects[i] = { x, y: top + (sh - h) / 2, w, h };
      x += w + inner;
    }
    along += (a.flow === "vertical" ? sh : sw) + between;
  });
  return rects;
}

/** Index of the page containing (x, y), or -1 over the gap between pages. */
export function pageAt(rects: Rect[], x: number, y: number): number {
  return rects.findIndex((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
}

/** Origin of page-local coordinates: strokes are stored relative to their page, so pages can move. */
export function origin(r: Rect): [number, number] {
  return r.w >= 2 * FAR ? [0, 0] : [r.x, r.y];
}

export function readSetup(m: { get(k: string): unknown } | null): Setup {
  if (!m || m.get("paper") === undefined) return LEGACY_SETUP;
  const pick = <K extends keyof Setup>(k: K, ok: (v: unknown) => boolean): Setup[K] =>
    ok(m.get(k)) ? (m.get(k) as Setup[K]) : LEGACY_SETUP[k];
  const num = (v: unknown) => typeof v === "number" && v >= 50 && v <= 20000;
  return {
    paper: pick("paper", (v) => typeof v === "string" && v in PAPER_LABELS),
    w: pick("w", num),
    h: pick("h", num),
    landscape: pick("landscape", (v) => typeof v === "boolean"),
    color: pick("color", (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)),
    template: pick("template", (v) => typeof v === "string"),
    ...(typeof m.get("texture") === "string" && m.get("texture") ? { texture: m.get("texture") as string } : {}),
  };
}
