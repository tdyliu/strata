/**
 * The small GPU surface the renderer draws through. WebGL2 (`webgl2.ts`) and WebGPU (`webgpu.ts`)
 * implement it; `renderer.ts` keeps every drawing decision. Coordinates are device pixels with the
 * origin at the top left; each backend converts to its own conventions.
 */

/** Device-pixel box [x0, y0, x1, y1], top-left origin. */
export type Box = [number, number, number, number];

export type PipelineId = "stamp" | "capsule" | "composite" | "fill" | "blit" | "page" | "mark" | "quad";

export type Factor = "ZERO" | "ONE" | "ONE_MINUS_SRC_ALPHA" | "DST_COLOR" | "ONE_MINUS_SRC_COLOR";

export interface Blend {
  op: "add" | "max";
  src: Factor;
  dst: Factor;
}

/** Premultiplied "over". */
export const OVER: Blend = { op: "add", src: "ONE", dst: "ONE_MINUS_SRC_ALPHA" };
/** Coverage that never darkens where it overlaps itself (pens, pencils). */
export const MAX: Blend = { op: "max", src: "ONE", dst: "ONE" };
/** Highlights multiplied over an opaque page. */
export const MULTIPLY: Blend = { op: "add", src: "DST_COLOR", dst: "ZERO" };

/** A render target: a texture you can draw into and sample. Backends attach their own fields. */
export interface Target {
  readonly kind: "target";
  readonly w: number;
  readonly h: number;
}

export interface Tex {
  readonly kind: "tex";
}

export interface Buf {
  readonly kind: "buf";
}

export interface Draw {
  /** null draws to the canvas. */
  dst: Target | null;
  /** Width and height drawn to, from the top left of `dst` (may be smaller than it). */
  viewport: [number, number];
  pipeline: PipelineId;
  /** null replaces (no blending). */
  blend: Blend | null;
  scissor: Box | null;
  /** Packed by `layout.ts` for this pipeline. */
  uniforms: Float32Array;
  /** In the pipeline's sampler order (see `layout.ts`); null binds an empty texture. */
  textures: (Tex | Target | null)[];
  /** 3 for a full-screen triangle, 4 for a quad strip. */
  vertices: number;
  /** Stamp or capsule data: `count` instances, `step` floats apart; a capsule's second node is `next` floats on. */
  instances?: { buf: Buf; count: number; step: number; next: number };
}

export interface Gpu {
  readonly kind: "webgl2" | "webgpu";
  /** Low-latency canvas: presenting straight from an input event shows sooner. */
  readonly desynchronized: boolean;
  /** Sizes the canvas drawing buffer. */
  resize(w: number, h: number): void;
  /** RGBA8 target; `linear` samples it smoothly (resampled layers), else nearest. */
  target(w: number, h: number, linear: boolean): Target;
  /** A mipmapped image texture from straight-alpha pixels. */
  image(src: TexImageSource, o?: { repeat?: boolean }): Tex;
  pixels(w: number, h: number, rgba: Uint8Array, o?: { repeat?: boolean }): Tex;
  /** Instance data. Replaces `into`'s contents if given; `stream` marks a one-off upload (live strokes). */
  vertices(data: Float32Array, into?: Buf, stream?: boolean): Buf;
  /** Clears `scissor` (or all) of `dst`; `viewport` as in `Draw`. */
  clear(dst: Target | null, rgba: readonly number[], scissor: Box | null, viewport: [number, number]): void;
  draw(d: Draw): void;
  /** Sends queued work to the GPU; call once a frame is drawn. */
  flush(): void;
  /** Resolves once the GPU has finished all submitted work (timing scripts). */
  finish(): Promise<void>;
  free(h: Target | Tex | Buf): void;
  /** The device or context went away: rebuild every resource (`recoverable`), or give up on this backend. */
  onLost?: (recoverable: boolean) => void;
  /** Lets go of the canvas context. */
  destroy(): void;
}
