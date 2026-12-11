/**
 * A fixed scene that exercises every drawing path: each default brush, every page template, a paper
 * texture, a PDF-like background, highlight marks, a dark (flipped) page, a translucent layer and an
 * image object. The backend self-test and the golden-image checks both draw it.
 */
import { brushSets, DEFAULT_SET_ID } from "../../brush/defaults";
import { buildStroke, POINT_STRIDE } from "../stroke";
import { DEFAULT_PRESSURE } from "../pressure";
import { template } from "../../doc/templates";
import type { DrawGroup, DrawItem, PageDraw } from "../renderer";
import type { View } from "../camera";
import type { ItemBackend } from "../../items/backend";

/** What drawing the scene needs from a renderer. */
export interface SceneRenderer extends ItemBackend {
  resize(cssW: number, cssH: number, dpr: number): void;
  setView(v: View): void;
  rebuild(pages: PageDraw[], groups: Iterable<DrawGroup>): void;
  present(active: DrawItem[]): void;
}

/** World size of the scene; it is scaled to fit whatever pixel size it is drawn at. */
export const SCENE_W = 840;
export const SCENE_H = 620;

const PW = 260;
const PH = 290;

function wave(x0: number, y0: number, len: number, amp: number, turns: number, n = 60): number[] {
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    pts.push(x0 + t * len, y0 + Math.sin(t * turns * Math.PI * 2) * amp, 0.2 + 0.8 * Math.sin(t * Math.PI), 20 * Math.cos(t * 3), 30, i * 8);
  }
  if (pts.length % POINT_STRIDE) throw new Error("bad stride");
  return pts;
}

function item(id: string, brush: string, color: string, pts: number[], off: [number, number], clip: PageDraw["rect"], extra: Partial<DrawItem> = {}): DrawItem | null {
  const b = brushSets().find((s) => s.id === DEFAULT_SET_ID)!.brushes.find((x) => x.id === `strata.${brush}`);
  if (!b) return null;
  const s = buildStroke({ id, brush, def: b.def, color, size: b.def.size.default * 1.5, pressure: DEFAULT_PRESSURE, points: pts });
  return { stamps: s.stamps, count: s.count, bbox: s.bbox, color, def: s.def, ribbon: s.ribbon, reach: s.reach, off, clip, ...extra };
}

/** A small picture for the object and the page background: diagonal colour bands. */
function picture(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  for (let i = 0; i < 8; i++) {
    g.fillStyle = `hsl(${i * 45} 70% 60% / ${0.4 + i * 0.075})`;
    g.fillRect((i * w) / 8, 0, w / 8, h);
  }
  g.fillStyle = "#123";
  g.font = "bold 20px sans-serif";
  g.fillText("Strata", 8, h / 2);
  return c;
}

export interface Scene {
  pages: PageDraw[];
  groups: DrawGroup[];
}

/** Builds the scene; uploads its object texture into `r`. `bg` is a background bitmap for page 6, if any. */
export function buildScene(r: ItemBackend, bg: ImageBitmap | null = null): Scene {
  const at = (i: number) => ({ x: 20 + (i % 3) * (PW + 20), y: 10 + Math.floor(i / 3) * (PH + 20), w: PW, h: PH });
  const pages: PageDraw[] = [
    { rect: at(0), color: "#FFFFFF", template: template("lined"), unbounded: false, marks: [{ quads: [30, 100, 200, 100, 30, 125, 200, 125].map((v, k) => v + (k % 2 ? at(0).y : at(0).x)), color: "#FFE14D" }] },
    { rect: at(1), color: "#FFFFFF", template: template("grid"), unbounded: false, texture: "kraft" },
    { rect: at(2), color: "#FFFFFF", template: template("dots"), unbounded: false, flip: true },
    { rect: at(3), color: "#FFF8E1", template: template("cornell"), unbounded: false },
    { rect: at(4), color: "#E8F4FF", template: template("music"), unbounded: false },
    { rect: at(5), color: "#FFFFFF", template: template("blank"), unbounded: false, bg },
  ];
  const brushes = ["pencil-2h", "pencil-6b", "fineliner", "ballpoint", "fountain", "marker", "highlighter", "airbrush", "watercolour", "chalk"];
  const colors = ["#1A1A1A", "#C62828", "#1565C0", "#2E7D32", "#6A1B9A"];
  const base: DrawItem[] = [];
  brushes.forEach((b, i) => {
    const pg = pages[i % 6].rect;
    const it = item(`s${i}`, b, colors[i % colors.length], wave(20, 40 + Math.floor(i / 6) * 120 + (i % 3) * 30, PW - 40, 14, 1.5 + i * 0.2), [pg.x, pg.y], pg, { flip: i % 6 === 2 });
    if (it) base.push(it);
  });
  // Highlighter over ink on the dark page, and ink running off a page edge (clipped).
  const dark = pages[2].rect;
  const hl = item("hl", "highlighter", "#FFE14D", wave(10, 60, PW - 20, 4, 0.5), [dark.x, dark.y], dark, { flip: true });
  if (hl) base.push(hl);
  const edge = pages[3].rect;
  const off = item("edge", "fineliner", "#000000", wave(150, 200, 200, 30, 2), [edge.x, edge.y], edge);
  if (off) base.push(off);
  // A selection-moved stroke (page-local affine) at reduced opacity.
  const sel = item("xf", "fountain", "#AD1457", wave(20, 220, 180, 10, 1), [edge.x, edge.y], edge, {
    xf: new Float32Array([0.94, 0.34, 0, -0.34, 0.94, 0, 40, -20, 1]),
    opacity: 0.7,
  });
  if (sel) base.push(sel);

  r.texture("scene.picture", picture(160, 100));
  const obj = pages[4].rect;
  const objects = [{
    src: "scene.picture",
    corners: [obj.x + 40, obj.y + 150, obj.x + 220, obj.y + 170, obj.x + 210, obj.y + 270, obj.x + 30, obj.y + 250],
    uv: [0, 0, 1, 1] as [number, number, number, number],
    clip: obj,
    opacity: 0.9,
  }];
  // Translucent layer: two crossing markers that must not darken where they overlap.
  const tl = pages[4].rect;
  const trans = [
    item("t1", "marker", "#00897B", wave(20, 60, PW - 40, 30, 1), [tl.x, tl.y], tl),
    item("t2", "marker", "#00897B", wave(20, 90, PW - 40, -30, 1), [tl.x, tl.y], tl),
  ].filter((x): x is DrawItem => !!x);
  return { pages, groups: [{ opacity: 1, objects, items: base }, { opacity: 0.5, items: trans }] };
}

/** Draws the scene to fill a `w` x `h` pixel canvas (dpr 1). */
export function drawScene(r: SceneRenderer, scene: Scene, w: number, h: number) {
  const k = Math.min(w / SCENE_W, h / SCENE_H);
  r.resize(w, h, 1);
  r.setView({ x: (w - SCENE_W * k) / 2, y: (h - SCENE_H * k) / 2, scale: k, angle: 0 });
  r.rebuild(scene.pages, scene.groups);
  r.present([]);
}

/** Reads a canvas back in the same task as the draw (no preserveDrawingBuffer needed). */
export function readCanvas(canvas: HTMLCanvasElement): Uint8ClampedArray {
  const c = document.createElement("canvas");
  c.width = canvas.width;
  c.height = canvas.height;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(canvas, 0, 0);
  return g.getImageData(0, 0, c.width, c.height).data;
}

/** Share of pixels whose channels all lie within `tol` of the other picture's. */
export function matchShare(a: Uint8ClampedArray, b: Uint8ClampedArray, tol: number): number {
  if (a.length !== b.length) return 0;
  let same = 0;
  for (let i = 0; i < a.length; i += 4)
    if (Math.abs(a[i] - b[i]) <= tol && Math.abs(a[i + 1] - b[i + 1]) <= tol && Math.abs(a[i + 2] - b[i + 2]) <= tol) same++;
  return same / (a.length / 4);
}
