import { describe, expect, it } from "vitest";
import { ItemTextures, textureKey, zoomBucket } from "./textures";
import type { ItemBackend } from "./backend";
import type { Item } from "../doc/items";
import { BgCache } from "../pdf/cache";
import "./builtins";

const text = (t: string, w = 100): Item => ({
  id: "a", kind: "text", x: 0, y: 0, w, h: 20, rot: 0, opacity: 1, text: t,
  style: { font: "sans", size: 16, color: "#000000", align: "left", bold: false, italic: false },
});

function fakeBackend() {
  const live = new Set<string>();
  const dropped: string[] = [];
  const b: ItemBackend = {
    texture: (k) => void live.add(k),
    has: (k) => live.has(k),
    drawQuad() {},
    drop: (k) => (live.delete(k), void dropped.push(k)),
  };
  return { b, live, dropped };
}

describe("zoomBucket", () => {
  it("rounds up to a power of two within the quality cap", () => {
    expect(zoomBucket(0.6, "standard")).toBe(1);
    expect(zoomBucket(1.5, "standard")).toBe(2);
    expect(zoomBucket(3, "standard")).toBe(2);
    expect(zoomBucket(3, "high")).toBe(4);
    expect(zoomBucket(9, "high")).toBe(4);
  });
});

describe("textureKey", () => {
  it("changes with content and bucket, not with position", () => {
    const k = textureKey(text("hi"), 1);
    expect(textureKey(text("ho"), 1)).not.toBe(k);
    expect(textureKey(text("hi", 120), 1)).not.toBe(k);
    expect(textureKey(text("hi"), 2)).not.toBe(k);
    expect(textureKey({ ...text("hi"), x: 50, rot: 30 }, 1)).toBe(k);
  });
});

describe("ItemTextures", () => {
  it("sweep drops keys not live", () => {
    const { b, live, dropped } = fakeBackend();
    const t = new ItemTextures(b);
    live.add("old");
    live.add("keep");
    t.adopt("old");
    t.adopt("keep");
    t.sweep(new Set(["keep"]));
    expect(dropped).toEqual(["old"]);
  });

  it("ten 4096² images stay within the cache cap", async () => {
    const cap = 96 * 2 ** 20;
    const closed: number[] = [];
    const fake = (i: number) => ({ width: 4096, height: 4096, close: () => closed.push(i) }) as unknown as ImageBitmap;
    let n = 0;
    const cache = new BgCache(cap, async () => fake(n++));
    for (let i = 0; i < 10; i++) {
      cache.frame();
      cache.get(`img${i}`, { kind: "image", asset: String(i) }, 4096);
      await Promise.resolve();
      await Promise.resolve();
    }
    cache.frame();
    cache.evict();
    expect(cache.bytes).toBeLessThanOrEqual(cap);
    expect(closed.length).toBeGreaterThan(0);
  });
});
