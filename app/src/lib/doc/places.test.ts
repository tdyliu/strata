import { describe, expect, it } from "vitest";
import { Places } from "./places";

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}
const v = (y: number) => ({ x: 10, y, scale: 0.5, angle: 0 });

describe("Places", () => {
  it("returns the last view saved for a path", () => {
    const p = new Places(mem());
    p.set("a.strata", v(-100));
    p.set("a.strata", v(-900));
    expect(p.get("a.strata")).toEqual(v(-900));
    expect(p.get("b.strata")).toBeNull();
  });

  it("survives a reload from storage", () => {
    const s = mem();
    new Places(s).set("a.strata", v(-5));
    expect(new Places(s).get("a.strata")).toEqual(v(-5));
  });

  it("keeps only the most recent notes", () => {
    const p = new Places(mem(), 2);
    p.set("a", v(1));
    p.set("b", v(2));
    p.set("a", v(3));
    p.set("c", v(4));
    expect(p.get("b")).toBeNull();
    expect(p.get("a")).toEqual(v(3));
  });

  it("ignores broken or non-finite stored views", () => {
    const s = mem();
    s.setItem("strata.places", JSON.stringify([["a", { x: 1, y: null, scale: 1, angle: 0 }], ["b", { x: 1, y: 2, scale: 0, angle: 0 }], 7]));
    expect(new Places(s).get("a")).toBeNull();
    expect(new Places(s).get("b")).toBeNull();
    s.setItem("strata.places", "{not json");
    expect(new Places(s).get("a")).toBeNull();
  });

  it("follows renamed paths", () => {
    const p = new Places(mem());
    p.set("old.strata", v(7));
    p.remap((path) => (path === "old.strata" ? "new.strata" : path));
    expect(p.get("new.strata")).toEqual(v(7));
    expect(p.get("old.strata")).toBeNull();
  });
});
