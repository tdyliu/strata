import { describe, expect, it } from "vitest";
import { IDENTITY, pinch, toScreen, toWorld, zoomAt, type View } from "./camera";

const v: View = { x: 30, y: -12, scale: 2.5, angle: 0.7 };

describe("camera", () => {
  it("toWorld inverts toScreen", () => {
    const [sx, sy] = toScreen(v, 13, 77);
    const [wx, wy] = toWorld(v, sx, sy);
    expect(wx).toBeCloseTo(13);
    expect(wy).toBeCloseTo(77);
  });

  it("zoomAt keeps the anchor fixed on screen", () => {
    const z = zoomAt(v, 400, 300, 1.7);
    const w = toWorld(v, 400, 300);
    const s = toScreen(z, w[0], w[1]);
    expect(s[0]).toBeCloseTo(400);
    expect(s[1]).toBeCloseTo(300);
    expect(z.scale).toBeCloseTo(v.scale * 1.7);
  });

  it("zoom is clamped", () => {
    expect(zoomAt(IDENTITY, 0, 0, 1e6).scale).toBe(32);
    expect(zoomAt(IDENTITY, 0, 0, 1e-6).scale).toBe(0.1);
  });

  it("pinch maps both world anchors onto the current touches", () => {
    const a0: [number, number] = [100, 100];
    const b0: [number, number] = [300, 160];
    const wa = toWorld(v, ...a0);
    const wb = toWorld(v, ...b0);
    const n = pinch(wa, wb, [120, 90], [360, 260], false);
    const sa = toScreen(n, wa[0], wa[1]);
    const sb = toScreen(n, wb[0], wb[1]);
    expect(sa[0]).toBeCloseTo(120);
    expect(sa[1]).toBeCloseTo(90);
    expect(sb[0]).toBeCloseTo(360);
    expect(sb[1]).toBeCloseTo(260);
  });

  it("pinch snaps near-zero rotation to 0", () => {
    const n = pinch([0, 0], [100, 0], [0, 0], [100, 3], true);
    expect(n.angle).toBe(0);
  });

  it("pinch with identical touches is a no-op", () => {
    const n = pinch([10, 20], [50, 80], [10, 20], [50, 80], true);
    expect(n.x).toBeCloseTo(0);
    expect(n.y).toBeCloseTo(0);
    expect(n.scale).toBeCloseTo(1);
    expect(n.angle).toBeCloseTo(0);
  });
});

describe("pinch snaps to right angles", () => {
  const at = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return pinch([0, 0], [100, 0], [0, 0], [100 * Math.cos(a), 100 * Math.sin(a)], true).angle;
  };
  it("snaps within 4° of 90, 180 and -90", () => {
    expect(at(88)).toBeCloseTo(Math.PI / 2);
    expect(Math.abs(at(178))).toBeCloseTo(Math.PI);
    expect(at(-93)).toBeCloseTo(-Math.PI / 2);
    expect(at(84)).toBeCloseTo((84 * Math.PI) / 180);
  });
});
