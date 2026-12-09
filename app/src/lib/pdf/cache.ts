import type { Bg } from "../doc/background";

interface Entry {
  bmp: ImageBitmap | null;
  /** Width of the render in flight, 0 if none. */
  loading: number;
  /** Frame in which it was last asked for. */
  used: number;
}

const size = (b: ImageBitmap) => b.width * b.height * 4;

/**
 * Decoded page backgrounds (PDF pages, images) under a byte cap. `get` returns the best bitmap
 * held now, of any size, and queues a sharper render when the held one is too small; `onReady`
 * fires when one arrives. Least recently used bitmaps go first, but never one asked for this frame.
 */
export class BgCache {
  private map = new Map<string, Entry>();
  private now = 0;
  bytes = 0;
  onReady: () => void = () => {};

  constructor(
    public cap: number,
    private load: (bg: Bg, px: number) => Promise<ImageBitmap>,
  ) {}

  /** Starts a new frame: bitmaps asked for from here on are pinned until the next one. */
  frame() {
    this.now++;
  }

  has(key: string): boolean {
    return !!this.map.get(key)?.bmp;
  }

  get(key: string, bg: Bg, px: number): ImageBitmap | null {
    let e = this.map.get(key);
    if (!e) this.map.set(key, (e = { bmp: null, loading: 0, used: 0 }));
    e.used = this.now;
    const held = e.bmp?.width ?? 0;
    if (held < px / 1.5 && e.loading < px / 1.5) this.fetch(key, e, bg, px);
    return e.bmp;
  }

  private fetch(key: string, e: Entry, bg: Bg, px: number) {
    e.loading = px;
    this.load(bg, px).then(
      (bmp) => {
        if (this.map.get(key) !== e) return bmp.close();
        e.loading = 0;
        if (e.bmp) {
          this.bytes -= size(e.bmp);
          e.bmp.close();
        }
        e.bmp = bmp;
        this.bytes += size(bmp);
        this.evict();
        this.onReady();
      },
      () => (e.loading = 0),
    );
  }

  /** Drops least recently used bitmaps until under the cap, sparing this frame's. */
  evict() {
    if (this.bytes <= this.cap) return;
    const old = [...this.map].filter(([, e]) => e.bmp && e.used < this.now).sort((a, b) => a[1].used - b[1].used);
    for (const [key, e] of old) {
      if (this.bytes <= this.cap) break;
      this.bytes -= size(e.bmp!);
      e.bmp!.close();
      this.map.delete(key);
    }
  }

  /** Forgets everything (a closed note, a quality change). */
  clear() {
    for (const e of this.map.values()) e.bmp?.close();
    this.map.clear();
    this.bytes = 0;
  }
}
