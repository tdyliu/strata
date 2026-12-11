import { describe, expect, it } from "vitest";
import { readBson, writeBsonForTest as bson } from "./bson";
import { importerFor } from "./registry";
import "./builtins";
import { fromY } from "../doc/note";

/** One Saber point, as Saber packs it: Float32 x, y, pressure. */
const pt = (x: number, y: number, p: number) => ({ $binary: new Uint8Array(new Float32Array([x, y, p]).buffer) });

describe("readBson", () => {
  it("reads every type Saber writes", () => {
    const b = bson({ d: 1.5, s: "hi", o: { n: 7 }, a: [1, 2], bin: { $binary: new Uint8Array([9, 8]) }, t: true, z: null, big: { $int64: 5n } });
    expect(readBson(b)).toEqual({ d: 1.5, s: "hi", o: { n: 7 }, a: [1, 2], bin: new Uint8Array([9, 8]), t: true, z: null, big: 5 });
  });
  it("rejects bytes that aren't BSON", () => {
    expect(() => readBson(new TextEncoder().encode("not bson at all"))).toThrow();
  });
});

describe("Saber import", () => {
  const note = (strokes: object[], extra: object = {}) =>
    bson({ v: 19, ni: 0, b: 0xfffffbf0, p: "lined", l: 40, lt: 3, z: [{ w: 1000, h: 1400, s: strokes, ...extra } as never], c: 0 });

  it("imports a page with a stroke, its colour and pressure", async () => {
    const b = note([{ shape: null, p: [pt(10, 10, 0.2), pt(50, 60, 1)], i: 0, ty: "fountainPen", pe: true, c: 0xff1e3a8a, s: 6 }]);
    const { doc } = await importerFor("a.sbn2")!.run(b, "a", { template: "blank" });
    expect(doc.pages.length).toBe(1);
    expect(doc.setup.w).toBe(1000);
    expect(doc.setup.color).toBe("#FFFBF0");
    expect(doc.pages.get(0).get("template")).toBe("lined");
    const s = fromY(doc.strokes(0).get(0));
    expect(s.color).toBe("#1E3A8A");
    expect(s.points[2]).toBeCloseTo(0.2, 5);
    expect(s.points[0]).toBeCloseTo(10, 5);
  });

  it("reads the old point maps too", async () => {
    const b = note([{ p: [{ x: 1, y: 2, p: 0.5 }, { x: 3, y: 4, p: 0.5 }], c: 0xff000000 }]);
    const { doc } = await importerFor("a.sbn2")!.run(b, "a", { template: "blank" });
    expect(doc.strokes(0).length).toBe(1);
  });

  it("says pictures stay behind (they're separate files)", async () => {
    const b = note([], { i: [{ id: 0, e: ".png", i: 0, x: 0, y: 0, w: 10, h: 10, a: 0 }] });
    const { notice } = await importerFor("a.sbn2")!.run(b, "a", { template: "blank" });
    expect(notice).toContain("skipped 1 item");
  });

  it("rejects a file that isn't a Saber note", async () => {
    await expect(importerFor("a.sbn2")!.run(new TextEncoder().encode("hello"), "a", { template: "blank" })).rejects.toThrow(/sbn2|Saber/);
  });
});

describe("readBson on hostile input", () => {
  it("rejects a negative string length instead of looping", () => {
    const b = new Uint8Array([0x10, 0, 0, 0, 0x02, 0x00, 0xfa, 0xff, 0xff, 0xff, 0, 0, 0, 0, 0, 0]);
    expect(() => readBson(b)).toThrow();
  });
  it("rejects a negative binary length", () => {
    const b = new Uint8Array([0x10, 0, 0, 0, 0x05, 0x00, 0xfa, 0xff, 0xff, 0xff, 0, 0, 0, 0, 0, 0]);
    expect(() => readBson(b)).toThrow();
  });
  it("ignores a __proto__ key", () => {
    const o = readBson(bson({ ["__proto__"]: { z: 1 } } as never));
    expect(Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null).toBe(true);
    expect((o as Record<string, unknown>).z).toBeUndefined();
  });
});
