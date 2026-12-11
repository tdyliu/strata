/**
 * Textures for painted objects (text boxes, stickies, plugin kinds). Each is painted once per content
 * and zoom bucket, off the pointer path (idle time), and dropped when no longer drawn.
 */
import type { Item } from "../doc/items";
import type { ItemBackend } from "./backend";
import type { PaintEnv } from "./kinds";
import { paintItem } from "./paint";

export type Quality = "standard" | "high";
const MAX_BUCKET: Record<Quality, number> = { standard: 2, high: 4 };
const MAX_SIDE: Record<Quality, number> = { standard: 2048, high: 4096 };

/** Smallest power of two at least the screen scale (device px per world unit), from 1 to the quality cap. */
export function zoomBucket(screenScale: number, quality: Quality): number {
  let b = 1;
  while (b < screenScale && b < MAX_BUCKET[quality]) b *= 2;
  return b;
}

/** FNV-1a, enough to tell contents apart in a cache key. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** Position, rotation and opacity don't change the picture, so they stay out of the key. */
export function textureKey(it: Item, bucket: number): string {
  const { x: _x, y: _y, rot: _r, opacity: _o, layer: _l, ...look } = it;
  return `${it.id}:${bucket}:${hash(JSON.stringify(look))}`;
}

export class ItemTextures {
  /** Keys uploaded to the backend by this cache. */
  private keys = new Set<string>();
  private painting = new Set<string>();
  /** Called when a texture finishes painting, so the caller can redraw. */
  onReady: () => void = () => {};
  quality: Quality = "standard";

  constructor(
    private backend: ItemBackend,
    private env: Omit<PaintEnv, "scale"> = { bitmap: async () => null },
  ) {}

  /** Uploads to a new backend from now on; it starts empty, so everything paints again on demand. */
  retarget(backend: ItemBackend) {
    this.backend = backend;
    this.keys.clear();
  }

  /** Records a key uploaded elsewhere so `sweep` manages it. */
  adopt(key: string) {
    this.keys.add(key);
  }

  /** The texture key if it's ready; otherwise queues the painting and returns null. */
  ensure(it: Item, bucket: number): string | null {
    const key = textureKey(it, bucket);
    if (this.backend.has(key)) return key;
    if (!this.painting.has(key)) {
      this.painting.add(key);
      idle(() => this.paint(it, bucket, key));
    }
    return null;
  }

  private async paint(it: Item, bucket: number, key: string) {
    try {
      this.backend.texture(key, await paintItem(it, bucket, this.env, MAX_SIDE[this.quality]));
      this.keys.add(key);
      this.onReady();
    } finally {
      this.painting.delete(key);
    }
  }

  /** Drops textures not in `live` (objects scrolled away, edited or deleted). */
  sweep(live: Set<string>) {
    for (const k of this.keys)
      if (!live.has(k)) {
        this.backend.drop(k);
        this.keys.delete(k);
      }
  }
}

function idle(fn: () => void) {
  if (typeof requestIdleCallback !== "undefined") requestIdleCallback(fn, { timeout: 200 });
  else setTimeout(fn, 0);
}
