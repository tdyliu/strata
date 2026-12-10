import { describe, expect, it } from "vitest";
import { PageCache, nearPages } from "./pagecache";

/** Values are their own byte size. */
function rig(budget: number) {
  const evicted: string[] = [];
  const c = new PageCache<string, number>(budget, (v) => v, (k) => evicted.push(k));
  return { c, evicted };
}

describe("PageCache", () => {
  it("evicts the least recently used page when over budget", () => {
    const { c, evicted } = rig(100);
    c.set("a", 40);
    c.set("b", 40);
    c.set("c", 40);
    expect(evicted).toEqual(["a"]);
    expect(c.get("a")).toBeUndefined();
    expect(c.get("b")).toBe(40);
  });

  it("touch refreshes recency", () => {
    const { c, evicted } = rig(100);
    c.set("a", 40);
    c.set("b", 40);
    c.touch("a");
    c.set("c", 40);
    expect(evicted).toEqual(["b"]);
  });

  it("pinned pages survive over budget", () => {
    const { c, evicted } = rig(50);
    c.pin(["a", "b"]);
    c.set("a", 40);
    c.set("b", 40);
    expect(evicted).toEqual([]);
    c.pin([]);
    c.set("c", 10); // 90 bytes: dropping "a" brings it to the 50-byte budget
    expect(evicted).toEqual(["a"]);
  });

  it("ensure loads an evicted page: set restores it", () => {
    const { c } = rig(50);
    c.set("a", 40);
    c.set("b", 40);
    expect(c.get("a")).toBeUndefined();
    c.set("a", 40);
    expect(c.get("a")).toBe(40);
  });

  it("replacing a page's value re-counts its bytes", () => {
    const { c, evicted } = rig(100);
    c.set("a", 40);
    c.set("a", 90);
    c.set("b", 5);
    expect(evicted).toEqual([]);
    c.set("b", 20);
    expect(evicted).toEqual(["a"]);
  });
});

describe("PageCache.resize", () => {
  it("re-counts a value that grew in place", () => {
    const evicted: string[] = [];
    const box = { a: [40], b: [40] };
    const c = new PageCache<string, number[]>(100, (v) => v[0], (k) => evicted.push(k));
    c.set("a", box.a);
    c.set("b", box.b);
    box.b[0] = 70;
    c.resize("b");
    expect(evicted).toEqual(["a"]);
  });
});

describe("nearPages", () => {
  const pages = Array.from({ length: 20 }, (_, i) => ({ x: 0, y: i * 1100, w: 800, h: 1000 }));
  it("returns the visible page and its neighbours within one view height", () => {
    expect(nearPages(pages, { x: 0, y: 5500, w: 800, h: 600 })).toEqual([4, 5, 6]);
  });
  it("leaves out pages ten screens away", () => {
    expect(nearPages(pages, { x: 0, y: 0, w: 800, h: 600 })).not.toContain(10);
  });
});
