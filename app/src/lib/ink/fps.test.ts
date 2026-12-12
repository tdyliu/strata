import { describe, expect, it } from "vitest";
import { frameDue, snapRate } from "./fps";

describe("frame rate cap", () => {
  it("no cap draws every frame", () => {
    expect(frameDue(1000, 999, 0)).toBe(true);
  });

  it("a 30 fps cap on a 120 Hz display draws every fourth frame", () => {
    let last = 0, drawn = 0;
    for (let t = 1000 / 120; t < 1000; t += 1000 / 120) if (frameDue(t, last, 30)) (last = t, drawn++);
    expect(drawn).toBeGreaterThanOrEqual(29);
    expect(drawn).toBeLessThanOrEqual(30);
  });

  it("a cap at the display's own rate never drops a frame to jitter", () => {
    let last = 0, drawn = 0;
    for (let i = 1; i <= 60; i++) {
      const t = i * (1000 / 60) + (i % 2 ? 0.8 : -0.8);
      if (frameDue(t, last, 60)) (last = t, drawn++);
    }
    expect(drawn).toBe(60);
  });

  it("snaps a measured frame interval to a common refresh rate", () => {
    expect(snapRate(8.4)).toBe(120);
    expect(snapRate(16.9)).toBe(60);
    expect(snapRate(6.9)).toBe(144);
    expect(snapRate(33.4)).toBe(30);
  });
});

describe("evenCap", () => {
  it("rounds a cap to a whole divisor of the display rate", async () => {
    const { evenCap, evenCaps } = await import("./fps");
    expect(evenCap(90, 120)).toBe(120);
    expect(evenCap(60, 120)).toBe(60);
    expect(evenCap(45, 120)).toBe(40);
    expect(evenCap(0, 120)).toBe(0);
    expect(evenCap(90, 0)).toBe(90);
    expect(evenCaps(120)).toEqual([60, 40, 30]);
    expect(evenCaps(60)).toEqual([30]);
  });

  it("a 90 cap on 120 Hz draws every frame (no 8/16 ms judder)", () => {
    let last = 0;
    let drawn = 0;
    for (let t = 1000 / 120; t < 1000; t += 1000 / 120) if (frameDue(t, last, 90, 120)) (last = t, drawn++);
    expect(drawn).toBeGreaterThanOrEqual(118);
  });
});
