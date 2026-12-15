import { describe, expect, it } from "vitest";
import { LASER_LIFE, Laser, fromWire, markGone, pointAlpha } from "./laser";

describe("laser", () => {
  it("a trail fades behind the tip and is forgotten once faded", () => {
    const l = new Laser();
    l.style = "trail";
    l.down(0, 0, 0, 0);
    for (let t = 10; t <= 500; t += 10) l.move(t, 0, t);
    const m = l.marks[0];
    expect(pointAlpha(m, 500, 500)).toBe(1);
    expect(pointAlpha(m, 150, 500)).toBeCloseTo(1 - 350 / LASER_LIFE.trail);
    l.up(500);
    expect(l.tick(500 + LASER_LIFE.trail - 1)).toBe(true);
    expect(l.tick(500 + LASER_LIFE.trail)).toBe(false);
  });

  it("drops faded points while drawing, so a long trail stays short", () => {
    const l = new Laser();
    l.style = "trail";
    l.down(0, 0, 0, 0);
    for (let t = 10; t <= 10_000; t += 10) l.move(t, 0, t);
    expect(l.marks[0].pts.length / 3).toBeLessThanOrEqual(LASER_LIFE.trail / 10 + 2);
  });

  it("an ink mark stays whole while drawing and fades as one after the lift", () => {
    const l = new Laser();
    l.style = "ink";
    l.down(0, 0, 0, 0);
    l.move(50, 0, 5000);
    const m = l.marks[0];
    expect(pointAlpha(m, 0, 5000)).toBe(1);
    l.up(5000);
    expect(pointAlpha(m, 0, 5000 + LASER_LIFE.ink / 2)).toBeCloseTo(0.5);
    expect(markGone(m, 5000 + LASER_LIFE.ink)).toBe(true);
  });

  it("goes over the wire as ages and comes back on the receiver's clock", () => {
    const l = new Laser();
    l.color = "#0A84FF";
    l.style = "trail";
    l.down(2, 10, 20, 1000);
    l.move(30, 20, 1100);
    const w = l.wire(1200)!;
    expect(w).toMatchObject({ page: 2, style: "trail", look: "neon", color: "#0A84FF", lifted: -1, pts: [10, 20, 200, 30, 20, 100] });
    const m = fromWire(w, 50_000);
    expect(m.pts).toEqual([10, 20, 49_800, 30, 20, 49_900]);
    expect(m.liftedAt).toBeNull();
    l.up(1200);
    expect(fromWire(l.wire(1300)!, 9000).liftedAt).toBe(8900);
  });

  it("thins a long mark for the wire but keeps the tip", () => {
    const l = new Laser();
    l.style = "ink";
    l.down(0, 0, 0, 0);
    for (let i = 1; i < 500; i++) l.move(i * 2, 0, i);
    const w = l.wire(500)!;
    expect(w.pts.length / 3).toBeLessThanOrEqual(100);
    expect(w.pts.slice(-3, -1)).toEqual([998, 0]);
  });
});

describe("laser looks", () => {
  it("sends the look, and reads a peer without one as neon", () => {
    const l = new Laser();
    l.look = "solid";
    l.down(0, 1, 1, 0);
    expect(l.wire(10)!.look).toBe("solid");
    expect(fromWire({ page: 0, style: "ink", color: "#FF3B30", pts: [1, 1, 0], lifted: -1 }, 5).look).toBe("neon");
  });
});
