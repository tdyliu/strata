/**
 * Object kinds: how each kind of page object measures, paints, edits and exports. The built-in text
 * box, image and sticky note register here like any plugin would (see builtins.ts).
 */
import type { Item, TextStyle } from "../doc/items";

export interface PaintEnv {
  /** Device pixels per world unit the picture is painted at. */
  scale: number;
  /** A decoded asset (`assets/<sha>.<ext>`), or null if it's missing. */
  bitmap(name: string): Promise<ImageBitmap | null>;
}

/** What an object's SVG needs from the exporter. */
export interface SvgEnv {
  /** A data URI for an asset (`assets/<sha>.<ext>`), or null if it's missing. */
  href(name: string): string | null;
  /** Width of one line of text in a style, world units. */
  measure(text: string, style: TextStyle): number;
}

export interface ItemKind {
  kind: string;
  label: string;
  /** False: page-level, drawn above every layer (sticky notes). */
  onLayer: boolean;
  /** Has an HTML editor (text, sticky). */
  editable: boolean;
  /** Size from content (text: height follows the wrapped lines). */
  measure?(it: Item, ctx: CanvasRenderingContext2D): [number, number];
  /** Drawn size when it differs from w × h (a folded sticky). */
  shown?(it: Item): [number, number];
  /** Draws into local, unrotated units: (0, 0) to the shown size. The caller applies scale. */
  paint(it: Item, ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, env: PaintEnv): void | Promise<void>;
  /** SVG markup in the same local units; without it, exports embed the painted picture. */
  svg?(it: Item, env: SvgEnv): string;
}

const kinds = new Map<string, ItemKind>();

export function registerItemKind(k: ItemKind) {
  kinds.set(k.kind, k);
}

export function itemKind(kind: string): ItemKind | undefined {
  return kinds.get(kind);
}

/** Size the object is drawn at. */
export function shownSize(it: Item): [number, number] {
  return kinds.get(it.kind)?.shown?.(it) ?? [it.w, it.h];
}

/** Stands in for a kind whose plugin isn't installed: draws its last picture, offers no editing. */
export const fallbackKind: ItemKind = {
  kind: "fallback",
  label: "Object",
  onLayer: true,
  editable: false,
  async paint(it, ctx, env) {
    const bmp = it.fallback ? await env.bitmap(`assets/${it.fallback}.png`) : null;
    if (bmp) ctx.drawImage(bmp, 0, 0, it.w, it.h);
    else {
      ctx.strokeStyle = "#8A8F8C";
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(0.5, 0.5, it.w - 1, it.h - 1);
    }
  },
};

/** The kind to draw an item with. */
export function kindOf(it: Item): ItemKind {
  return kinds.get(it.kind) ?? fallbackKind;
}
