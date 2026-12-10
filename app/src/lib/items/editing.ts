/**
 * Typing into text boxes and sticky notes. An HTML textarea sits over the object while it's edited;
 * when editing ends, the whole session lands in the note as one undo step.
 */
import type { View } from "../ink/camera";
import type { NoteDoc } from "../doc/note";
import { readItem, type ItemBase, type TextStyle } from "../doc/items";
import { LINE_HEIGHT, cssFont, layoutText } from "./textlayout";

export const defaultTextStyle = (color: string): TextStyle => ({ font: "sans", size: 16, color, align: "left", bold: false, italic: false });

/** Width of a box made by a tap (a drag sets its own). */
export const DEFAULT_TEXT_WIDTH = 240;

/** A text box being made: centred on (x, y) as a one-line box `w` wide. */
export interface Draft {
  kind: "text";
  x: number;
  y: number;
  w: number;
  style: TextStyle;
  layer?: string;
}

/** CSS `matrix()` mapping the editor's local box (0..w, 0..h, world units) onto the screen. */
export function editorTransform(it: Pick<ItemBase, "x" | "y" | "w" | "h" | "rot">, pageOrigin: readonly [number, number], view: View): string {
  const r = (it.rot * Math.PI) / 180;
  const [cr, sr] = [Math.cos(r), Math.sin(r)];
  const [cv, sv] = [Math.cos(view.angle) * view.scale, Math.sin(view.angle) * view.scale];
  // Local -> world: rotate about the centre; world -> screen: the view.
  const a = cv * cr - sv * sr;
  const b = sv * cr + cv * sr;
  const c = -(cv * sr + sv * cr);
  const d = cv * cr - sv * sr;
  const [lx, ly] = [-it.w / 2, -it.h / 2];
  const wx = cr * lx - sr * ly + it.x + pageOrigin[0];
  const wy = sr * lx + cr * ly + it.y + pageOrigin[1];
  return `matrix(${a},${b},${c},${d},${cv * wx - sv * wy + view.x},${sv * wx + cv * wy + view.y})`;
}

export function measureText(text: string, style: TextStyle, width: number, measure: (s: string) => number): number {
  return layoutText(text, style, width, measure).height;
}

/**
 * Ends an editing session as one undo step: a new box is added (if it has text), an existing one
 * takes the text and style (or is removed when emptied). Height follows the text; the top edge stays.
 */
export function commitEdit(doc: NoteDoc, page: number, target: { id: string } | Draft, text: string, style: TextStyle, measure: (text: string, style: TextStyle, w: number) => number) {
  const empty = !text.trim();
  if ("id" in target) {
    const m = doc.items(page).toArray().find((x) => x.get("id") === target.id);
    if (!m) return;
    const it = readItem(m);
    // A sticky keeps its square (and stays, even empty); a text box fits its text.
    if (it.kind === "sticky") return doc.updateItems(page, [{ id: target.id, patch: { text, style } }]);
    if (empty) return doc.deleteItems(page, [target.id]);
    const h = measure(text, style, it.w);
    const shift = (h - it.h) / 2;
    const r = (it.rot * Math.PI) / 180;
    doc.updateItems(page, [{ id: target.id, patch: { text, style, h, x: it.x - shift * Math.sin(r), y: it.y + shift * Math.cos(r) } }]);
    return;
  }
  if (empty) return;
  const h = measure(text, style, target.w);
  const h0 = LINE_HEIGHT * target.style.size;
  doc.addItem(page, { kind: "text", text, style, x: target.x, y: target.y + (h - h0) / 2, w: target.w, h, rot: 0, opacity: 1, ...(target.layer ? { layer: target.layer } : {}) });
}

let measurer: OffscreenCanvasRenderingContext2D | null = null;

/** Wrapped height with the browser's own text metrics (the bundled fonts once loaded). */
export function canvasMeasure(text: string, style: TextStyle, w: number): number {
  measurer ??= new OffscreenCanvas(1, 1).getContext("2d")!;
  measurer.font = cssFont(style);
  return measureText(text, style, w, (s) => measurer!.measureText(s).width);
}
