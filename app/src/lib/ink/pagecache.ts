import type { Rect } from "../doc/paper";

/** Stamp bytes kept for pages away from the view before the least recently used are dropped. */
export const STAMP_BUDGET = 64 * 2 ** 20;

/**
 * Per-page derived data with a byte budget: least recently used pages are evicted first; pinned
 * pages (near the view) never are, even over budget; the page just set is never evicted by it.
 */
export class PageCache<K, V> {
  private map = new Map<K, { v: V; bytes: number }>();
  private pinned = new Set<K>();
  private total = 0;

  constructor(
    private budget: number,
    private size: (v: V) => number,
    private onEvict: (k: K, v: V) => void,
  ) {}

  get(k: K): V | undefined {
    return this.map.get(k)?.v;
  }

  /** Marks a page as just used. */
  touch(k: K) {
    const e = this.map.get(k);
    if (!e) return;
    this.map.delete(k);
    this.map.set(k, e);
  }

  set(k: K, v: V) {
    const old = this.map.get(k);
    if (old) {
      this.total -= old.bytes;
      this.map.delete(k);
    }
    const bytes = this.size(v);
    this.map.set(k, { v, bytes });
    this.total += bytes;
    this.trim(k);
  }

  /** Replaces the set of pages that must stay (those near the view). */
  pin(keys: Iterable<K>) {
    this.pinned = new Set(keys);
    this.trim();
  }

  /** Re-counts a page whose value grew or shrank in place. */
  resize(k: K) {
    const e = this.map.get(k);
    if (!e) return;
    this.total += this.size(e.v) - e.bytes;
    e.bytes = this.size(e.v);
    this.trim(k);
  }

  private trim(keep?: K) {
    for (const [k, e] of this.map) {
      if (this.total <= this.budget) return;
      if (k === keep || this.pinned.has(k)) continue;
      this.map.delete(k);
      this.total -= e.bytes;
      this.onEvict(k, e.v);
    }
  }
}

/** Indices of pages within one view size of the view (the ones whose ink is kept ready). */
export function nearPages(rects: readonly Rect[], view: Rect): number[] {
  const x0 = view.x - view.w, x1 = view.x + 2 * view.w, y0 = view.y - view.h, y1 = view.y + 2 * view.h;
  const out: number[] = [];
  rects.forEach((r, i) => {
    if (r.x + r.w >= x0 && r.x <= x1 && r.y + r.h >= y0 && r.y <= y1) out.push(i);
  });
  return out;
}
