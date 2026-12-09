/** Painting one object into its own picture, for screen textures, exports and thumbnails. */
import type { Item } from "../doc/items";
import { assetBytes } from "../pdf/bg";
import { fontsReady } from "./fonts";
import { kindOf, shownSize, type PaintEnv } from "./kinds";

/** An image asset from the open notes' files. */
export async function decodeAsset(name: string): Promise<ImageBitmap | null> {
  const b = assetBytes(name);
  if (!b) return null;
  try {
    return await createImageBitmap(new Blob([b as BlobPart]));
  } catch {
    return null;
  }
}

/** The object as shown, `scale` px per world unit (lowered so no side passes `maxSide`). */
export async function paintItem(it: Item, scale: number, env: Omit<PaintEnv, "scale">, maxSide = Infinity): Promise<OffscreenCanvas | HTMLCanvasElement> {
  await fontsReady();
  const [w, h] = shownSize(it);
  const s = Math.min(scale, maxSide / Math.max(w, h, 1));
  const cw = Math.max(1, Math.ceil(w * s));
  const ch = Math.max(1, Math.ceil(h * s));
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(cw, ch) : Object.assign(document.createElement("canvas"), { width: cw, height: ch });
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.scale(cw / Math.max(w, 1e-6), ch / Math.max(h, 1e-6));
  await kindOf(it).paint(it, ctx, { ...env, scale: s });
  return canvas;
}
