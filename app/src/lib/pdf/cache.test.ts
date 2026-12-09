import { describe, expect, it } from "vitest";
import type { Bg } from "../doc/background";
import { BgCache } from "./cache";

const bg = (index: number): Bg => ({ kind: "pdf", asset: "a".repeat(64), index });
/** A stand-in bitmap: only width, height and close matter to the cache. */
const bitmap = (w: number) => ({ width: w, height: w, close() {} }) as unknown as ImageBitmap;

function cache(cap: number) {
  const calls: [number, number][] = [];
  const c = new BgCache(cap, async (b, px) => {
    calls.push([(b as { index: number }).index, px]);
    return bitmap(px);
  });
  return { c, calls };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("BgCache", () => {
  it("returns null, then the bitmap after load", async () => {
    const { c } = cache(1e9);
    let ready = 0;
    c.onReady = () => ready++;
    expect(c.get("k0", bg(0), 100)).toBeNull();
    await tick();
    expect(ready).toBe(1);
    expect(c.get("k0", bg(0), 100)?.width).toBe(100);
  });

  it("evicts the least recently used past the cap", async () => {
    const { c } = cache(100 * 100 * 4 * 2); // room for two 100 px bitmaps
    for (const i of [0, 1, 2]) {
      c.frame();
      c.get(`k${i}`, bg(i), 100);
      await tick();
    }
    c.frame();
    c.evict();
    expect(c.bytes).toBeLessThanOrEqual(100 * 100 * 4 * 2);
    expect(c.has("k0")).toBe(false);
    expect(c.has("k2")).toBe(true);
  });

  it("keeps bitmaps requested this frame even over the cap", async () => {
    const { c } = cache(1);
    c.frame();
    c.get("k0", bg(0), 100);
    await tick();
    c.get("k0", bg(0), 100);
    c.evict();
    expect(c.has("k0")).toBe(true);
  });

  it("queues a sharper render only when the held one is smaller than px / 1.5", async () => {
    const { c, calls } = cache(1e9);
    c.get("k0", bg(0), 100);
    await tick();
    c.get("k0", bg(0), 140);
    await tick();
    expect(calls).toEqual([[0, 100]]);
    c.get("k0", bg(0), 200);
    await tick();
    expect(calls).toEqual([
      [0, 100],
      [0, 200],
    ]);
  });
});
