/**
 * Page objects (format 5): text boxes, images, sticky notes and plugin kinds, in `pages[i].items`.
 * Kind data sits flat on each item's Y.Map, like stroke keys, so fields merge independently;
 * typed text is a Y.Text so concurrent typing merges and a plugin can use its attributes.
 */
import * as Y from "yjs";

export interface TextStyle {
  font: "sans" | "serif" | "mono";
  size: number;
  color: string;
  align: "left" | "center" | "right";
  bold: boolean;
  italic: boolean;
}

export interface ItemBase {
  id: string;
  kind: string;
  /** Layer id; absent or unknown = the page's bottom layer. Ignored for stickies. */
  layer?: string;
  /** Page-local centre, world units. */
  x: number;
  y: number;
  /** Unrotated size, world units. */
  w: number;
  h: number;
  /** Degrees clockwise about the centre. */
  rot: number;
  opacity: number;
  /** sha-256 of a PNG in assets/: a plugin kind's last picture, drawn when the plugin is missing. */
  fallback?: string;
}

export type TextItem = ItemBase & { kind: "text"; text: string; style: TextStyle };
/** `crop` is [x, y, w, h] as fractions of the image. */
export type ImageItem = ItemBase & { kind: "image"; asset: string; ext: "png" | "jpg"; crop?: [number, number, number, number] };
export type StickyItem = ItemBase & { kind: "sticky"; text: string; color: string; open: boolean; style: TextStyle };
export type OtherItem = ItemBase & { [k: string]: unknown };
export type Item = TextItem | ImageItem | StickyItem | OtherItem;
/** An item without its id, per kind (Omit over the union would merge the kinds). */
type DistOmit<T> = T extends unknown ? Omit<T, "id"> : never;
export type NewItem = DistOmit<Item>;

/** Kinds that hold typed text in a Y.Text under `text`. */
const TEXT_KEY = "text";

/** A plain copy of an item map (Y.Text read as a string; rot and opacity defaulted). */
export function readItem(m: Y.Map<unknown>): Item {
  const out: Record<string, unknown> = { rot: 0, opacity: 1 };
  for (const [k, v] of m.entries()) out[k] = v instanceof Y.Text ? v.toString() : v;
  return out as unknown as Item;
}

/** A new item map from plain fields (a `text` string becomes a Y.Text). */
export function itemMap(it: Item): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(it)) {
    if (v === undefined) continue;
    m.set(k, k === TEXT_KEY && typeof v === "string" ? new Y.Text(v) : v);
  }
  return m;
}

/** Replaces the content of an item's Y.Text (creating it if missing). Call inside a transaction. */
export function writeText(m: Y.Map<unknown>, text: string) {
  const t = m.get(TEXT_KEY);
  if (t instanceof Y.Text) {
    if (t.toString() === text) return;
    t.delete(0, t.length);
    t.insert(0, text);
  } else m.set(TEXT_KEY, new Y.Text(text));
}

/** Corners, page-local, clockwise from the top-left (before rotation). */
export function itemCorners(it: Pick<ItemBase, "x" | "y" | "w" | "h" | "rot">): [number, number][] {
  const a = (it.rot * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const hw = it.w / 2;
  const hh = it.h / 2;
  return ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as const).map(([dx, dy]) => [it.x + dx * c - dy * s, it.y + dx * s + dy * c]);
}

/** Axis-aligned bounds of the rotated item: [x0, y0, x1, y1]. */
export function itemBox(it: Pick<ItemBase, "x" | "y" | "w" | "h" | "rot">): [number, number, number, number] {
  const cs = itemCorners(it);
  const xs = cs.map((p) => p[0]);
  const ys = cs.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The asset files an item uses. */
export function itemAssets(m: Y.Map<unknown>): string[] {
  const out: string[] = [];
  if (m.get("kind") === "image" && typeof m.get("asset") === "string") out.push(`assets/${m.get("asset")}.${m.get("ext") === "jpg" ? "jpg" : "png"}`);
  const fb = m.get("fallback");
  if (typeof fb === "string") out.push(`assets/${fb}.png`);
  return out;
}

/** Whether a page-local point is on the object, drawn at `size` (default w × h). */
export function hitItem(it: Pick<ItemBase, "x" | "y" | "w" | "h" | "rot">, x: number, y: number, size: [number, number] = [it.w, it.h]): boolean {
  const r = (-it.rot * Math.PI) / 180;
  const dx = x - it.x;
  const dy = y - it.y;
  const u = dx * Math.cos(r) - dy * Math.sin(r);
  const v = dx * Math.sin(r) + dy * Math.cos(r);
  return Math.abs(u) <= size[0] / 2 && Math.abs(v) <= size[1] / 2;
}
