/**
 * What drawing page objects needs from a GPU renderer. The WebGL2 Renderer implements it; a WebGPU
 * backend (phase 10) would implement the same four calls, and no object code changes.
 */
import type { Rect } from "../doc/paper";

export interface ItemBackend {
  /** Uploads (or replaces) a texture under `key`. Pixels are straight alpha; the backend premultiplies. */
  texture(key: string, src: TexImageSource): void;
  has(key: string): boolean;
  /**
   * Draws a texture (by key, or a cached bitmap) onto a world-space quad. `corners` is 8 numbers:
   * top-left, top-right, bottom-right, bottom-left. `uv` is [u0, v0, u1, v1] of the source.
   */
  drawQuad(src: string | ImageBitmap, corners: number[], uv: [number, number, number, number], clip: Rect, opacity: number): void;
  drop(key: string): void;
}

/** One object ready to draw. */
export interface ObjectDraw {
  src: string | ImageBitmap;
  corners: number[];
  uv: [number, number, number, number];
  clip: Rect;
  opacity: number;
}
