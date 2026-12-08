import { describe, expect, it } from "vitest";
import { TouchTracker, type GestureEvent } from "./gestures";

function track() {
  const out: GestureEvent[] = [];
  return { t: new TouchTracker((e) => out.push(e)), out, kinds: () => out.map((e) => e.kind) };
}

describe("TouchTracker", () => {
  it("two- and three-finger taps", () => {
    const a = track();
    a.t.down(1, 100, 100, 0);
    a.t.down(2, 200, 100, 30);
    a.t.up(1, 120);
    a.t.up(2, 140);
    expect(a.out).toContainEqual({ kind: "tap", fingers: 2 });
    const b = track();
    b.t.down(1, 100, 100, 0);
    b.t.down(2, 200, 100, 20);
    b.t.down(3, 300, 100, 40);
    b.t.up(1, 150);
    b.t.up(2, 160);
    b.t.up(3, 170);
    expect(b.out).toContainEqual({ kind: "tap", fingers: 3 });
    expect(b.kinds()).not.toContain("pinch-start");
  });

  it("no tap when a finger lands late, lifts late, or moves", () => {
    const a = track();
    a.t.down(1, 100, 100, 0);
    a.t.down(2, 200, 100, 300);
    a.t.up(1, 350);
    a.t.up(2, 360);
    expect(a.kinds()).not.toContain("tap");
    const b = track();
    b.t.down(1, 100, 100, 0);
    b.t.down(2, 200, 100, 10);
    b.t.up(1, 100);
    b.t.up(2, 300);
    expect(b.kinds()).not.toContain("tap");
    const c = track();
    c.t.down(1, 100, 100, 0);
    c.t.down(2, 200, 100, 10);
    c.t.move(2, 215, 100, 50);
    c.t.up(1, 100);
    c.t.up(2, 110);
    expect(c.kinds()).not.toContain("tap");
    expect(c.kinds()).toContain("pinch-start");
  });

  it("a palm-sized touch cancels and never taps", () => {
    const a = track();
    a.t.down(1, 100, 100, 0);
    a.t.down(2, 200, 100, 10, 60, 60);
    expect(a.t.isPalm(2)).toBe(true);
    a.t.up(1, 100);
    a.t.up(2, 110);
    expect(a.kinds()).not.toContain("tap");
  });

  it("two-finger hold starts a scrub; horizontal drag steps", () => {
    const a = track();
    a.t.down(1, 100, 100, 0);
    a.t.down(2, 200, 100, 10);
    a.t.tick(520);
    expect(a.kinds()).toContain("scrub-start");
    a.t.move(1, 65, 100, 600);
    a.t.move(2, 165, 100, 600);
    a.t.move(1, 30, 100, 650);
    a.t.move(2, 130, 100, 650);
    const steps = a.out.filter((e) => e.kind === "scrub").reduce((n, e) => n + (e as { steps: number }).steps, 0);
    expect(steps).toBe(-2);
    a.t.up(1, 700);
    expect(a.kinds()).toContain("scrub-end");
    expect(a.kinds()).not.toContain("tap");
  });

  it("one-finger hold", () => {
    const a = track();
    a.t.down(1, 100, 100, 0);
    a.t.move(1, 109, 100, 100);
    a.t.tick(460);
    expect(a.out).toContainEqual({ kind: "hold", x: 109, y: 100 });
    const b = track();
    b.t.down(1, 100, 100, 0);
    b.t.move(1, 112, 100, 100);
    b.t.tick(460);
    expect(b.kinds()).not.toContain("hold");
    const c = track();
    c.t.down(1, 100, 100, 0);
    c.t.down(2, 300, 100, 100);
    c.t.tick(460);
    expect(c.kinds()).not.toContain("hold");
  });

  it("a pen cancels a pending gesture", () => {
    const a = track();
    a.t.down(1, 100, 100, 0);
    a.t.down(2, 200, 100, 10);
    a.t.penDown();
    a.t.up(1, 100);
    a.t.up(2, 110);
    expect(a.kinds()).toContain("cancel");
    expect(a.kinds()).not.toContain("tap");
  });
});
