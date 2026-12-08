import { describe, expect, it } from "vitest";
import { arcValue, hoverPress, segmentAt, segmentCentre } from "./wheel";

describe("segmentAt", () => {
  it("finds each of 8 segments at its centre, clockwise from the top", () => {
    for (let i = 0; i < 8; i++) {
      const [x, y] = segmentCentre(i, 8, 60);
      expect(segmentAt(x, y, 40, 96, 8)).toBe(i);
    }
    expect(segmentAt(0, -60, 40, 96, 8)).toBe(0); // straight up
    expect(segmentAt(60, 0, 40, 96, 8)).toBe(2); // east
  });
  it("is null inside the centre and outside the ring", () => {
    expect(segmentAt(0, -20, 40, 96, 8)).toBeNull();
    expect(segmentAt(0, 0, 40, 96, 8)).toBeNull();
    expect(segmentAt(0, -110, 40, 96, 8)).toBeNull();
  });
});

describe("arcValue", () => {
  const W = Math.PI;
  it("runs 0 to 1 along a clockwise arc", () => {
    // Left arc: south-west (3π/4) up to north-west (5π/4).
    const from = (3 * W) / 4, to = (5 * W) / 4;
    expect(arcValue(Math.cos(from) * 100, Math.sin(from) * 100, from, to)).toBeCloseTo(0);
    expect(arcValue(Math.cos(to) * 100, Math.sin(to) * 100, from, to)).toBeCloseTo(1);
    expect(arcValue(-100, 0, from, to)).toBeCloseTo(0.5);
  });
  it("runs counter-clockwise when `to` is less than `from`", () => {
    // Right arc: south-east (π/4) up to north-east (-π/4).
    expect(arcValue(Math.cos(W / 4), Math.sin(W / 4), W / 4, -W / 4)).toBeCloseTo(0);
    expect(arcValue(Math.cos(-W / 4), Math.sin(-W / 4), W / 4, -W / 4)).toBeCloseTo(1);
    expect(arcValue(100, 0, W / 4, -W / 4)).toBeCloseTo(0.5);
  });
  it("is null off the arc", () => {
    expect(arcValue(100, 0, (3 * W) / 4, (5 * W) / 4)).toBeNull();
    expect(arcValue(0, 100, W / 4, -W / 4)).toBeNull();
  });
});

describe("hoverPress", () => {
  const pen = (buttons: number, pressure = 0) => ({ buttons, pressure, pointerType: "pen" });
  it("is true when a hovering pen's button goes down", () => {
    expect(hoverPress(0, pen(2))).toBe(true);
  });
  it("is false when the button was already down, in contact, or not a pen", () => {
    expect(hoverPress(2, pen(2))).toBe(false);
    expect(hoverPress(0, pen(3, 0.4))).toBe(false);
    expect(hoverPress(1, pen(3, 0.4))).toBe(false);
    expect(hoverPress(0, { buttons: 2, pressure: 0, pointerType: "mouse" })).toBe(false);
  });
});
