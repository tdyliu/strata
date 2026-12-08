import { describe, expect, it } from "vitest";
import { compileDyn } from "./dynamics";
import { rng } from "./rng";

const id = (p: number) => p;
const linear = { kind: "exp", k: 0 } as const;

describe("compileDyn", () => {
  it("input none is always 1", () => {
    const f = compileDyn({ input: "none", curve: linear, min: 0.3 }, id);
    expect(f({ p: 0, tilt: 0, vel: 0 })).toBe(1);
    expect(f({ p: 0.5, tilt: 1, vel: 1 })).toBe(1);
  });

  it("pressure maps through min..1", () => {
    const f = compileDyn({ input: "pressure", curve: linear, min: 0.2 }, id);
    expect(f({ p: 0, tilt: 0, vel: 0 })).toBeCloseTo(0.2);
    expect(f({ p: 1, tilt: 0, vel: 0 })).toBeCloseTo(1);
  });

  it("pressure runs through the user's curve first", () => {
    const f = compileDyn({ input: "pressure", curve: linear, min: 0 }, () => 0.25);
    expect(f({ p: 0.9, tilt: 0, vel: 0 })).toBeCloseTo(0.25);
  });

  it("tilt and velocity read their own inputs", () => {
    const t = compileDyn({ input: "tilt", curve: linear, min: 0 }, id);
    const v = compileDyn({ input: "velocity", curve: linear, min: 0 }, id);
    const s = { p: 0, tilt: 0.4, vel: 0.7 };
    expect(t(s)).toBeCloseTo(0.4);
    expect(v(s)).toBeCloseTo(0.7);
  });
});

describe("rng", () => {
  it("is deterministic per seed and in [0, 1)", () => {
    const a = rng("a"), a2 = rng("a"), b = rng("b");
    const xs = Array.from({ length: 5 }, a);
    expect(Array.from({ length: 5 }, a2)).toEqual(xs);
    expect(Array.from({ length: 5 }, b)).not.toEqual(xs);
    for (const x of Array.from({ length: 1000 }, a)) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});
