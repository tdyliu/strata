import { describe, expect, it } from "vitest";
import { brushHash, normalize } from "./def";
import { REDACTION_MARKER } from "./defaults";

describe("normalize drops junk", () => {
  it("rebuilds dynamics curves without unknown keys", () => {
    const d = normalize({ v: 1, dynamics: { size: { input: "pressure", curve: { kind: "exp", k: 1, junk: "x".repeat(1000) } } } })!;
    expect(d.dynamics.size.curve).toEqual({ kind: "exp", k: 1 });
    const p = normalize({ v: 1, dynamics: { size: { input: "pressure", curve: { kind: "points", points: [[0.5, 0.5]], extra: 1 } } } })!;
    expect(Object.keys(p.dynamics.size.curve)).toEqual(["kind", "points"]);
  });
});

describe("normalize", () => {
  it("fills defaults from a bare v1 object", () => {
    const d = normalize({ v: 1 })!;
    expect(d.spacing).toBe(0.1);
    expect(d.flow).toBe(1);
    expect(d.opacity).toBe(1);
    expect(d.eraser).toBeNull();
    expect(d.dynamics.size.input).toBe("none");
  });

  it("clamps bad numbers and drops unknown keys", () => {
    const d = normalize({ v: 1, spacing: NaN, scatter: -3, flow: 9, extra: 1, tip: { hardness: 5, junk: 2 } })!;
    expect(d.spacing).toBe(0.1);
    expect(d.scatter).toBe(0);
    expect(d.flow).toBe(1);
    expect(d.tip.hardness).toBe(1);
    expect("extra" in d).toBe(false);
    expect("junk" in d.tip).toBe(false);
  });

  it("rejects non-objects and other versions", () => {
    expect(normalize({ v: 2 })).toBeNull();
    expect(normalize("x")).toBeNull();
    expect(normalize(null)).toBeNull();
  });

  it("replaces an invalid curve with the default", () => {
    const d = normalize({ v: 1, dynamics: { size: { input: "pressure", curve: { kind: "bogus" }, min: 0.2 } } })!;
    expect(d.dynamics.size.input).toBe("pressure");
    expect(d.dynamics.size.min).toBe(0.2);
    expect(d.dynamics.size.curve).toEqual({ kind: "exp", k: 0 });
  });

  it("is idempotent", () => {
    const d = normalize({ v: 1, name: "X", spacing: 0.3, angle: { mode: "tilt", deg: 10 } })!;
    expect(normalize(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });
});

describe("brushHash", () => {
  it("ignores key order", async () => {
    const a = normalize({ v: 1, name: "A", spacing: 0.2 })!;
    const reordered = Object.fromEntries(Object.entries(a).reverse());
    expect(await brushHash(normalize(reordered)!)).toBe(await brushHash(a));
  });

  it("changes when a field changes and is 16 hex chars", async () => {
    const a = normalize({ v: 1 })!;
    const b = normalize({ v: 1, flow: 0.5 })!;
    const ha = await brushHash(a);
    expect(ha).toMatch(/^[0-9a-f]{16}$/);
    expect(await brushHash(b)).not.toBe(ha);
  });
});

describe("redact", () => {
  it("normalize defaults redact to false and keeps true", () => {
    expect(normalize({ v: 1, name: "x" })!.redact).toBe(false);
    expect(normalize({ v: 1, name: "x", redact: true })!.redact).toBe(true);
    expect(normalize({ v: 1, name: "x", redact: "yes" })!.redact).toBe(false);
  });

  it("redaction marker hash differs from the same brush without redact", () => {
    const m = REDACTION_MARKER;
    expect(m).toMatchObject({ redact: true, opacity: 1, blend: "normal", eraser: null });
    expect(brushHash(m)).not.toBe(brushHash({ ...m, redact: false }));
  });
});
