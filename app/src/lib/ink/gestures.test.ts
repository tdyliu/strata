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
    c.t.move(2, 220, 100, 50);
    c.t.up(1, 100);
    c.t.up(2, 110);
    expect(c.kinds()).not.toContain("tap");
    expect(c.kinds()).toContain("pinch-start");
  });

  it("a screen that reports one size for every touch has fingers, not palms", () => {
    const a = track(); // a Galaxy Book5 Pro 360 says 50 x 50 for a fingertip
    a.t.down(1, 100, 100, 0, 50, 50);
    a.t.down(2, 200, 100, 20, 50, 50);
    expect(a.t.count).toBe(2);
    a.t.up(1, 120);
    a.t.up(2, 130);
    expect(a.out).toContainEqual({ kind: "tap", fingers: 2 });
  });

  it("a palm-sized touch cancels and never taps", () => {
    const a = track();
    a.t.down(1, 100, 100, 0, 30, 30);
    a.t.down(2, 200, 100, 10, 60, 60);
    expect(a.t.isPalm(2)).toBe(true);
    a.t.up(1, 100);
    a.t.up(2, 110);
    expect(a.kinds()).not.toContain("tap");
  });

  it("touches near the pen are palms: while it draws or hovers, and just after it leaves", () => {
    const a = track();
    a.t.pen(1000);
    a.t.down(1, 100, 100, 1200);
    expect(a.t.isPalm(1)).toBe(true);
    a.t.up(1, 1300);
    a.t.pen(3000);
    a.t.down(2, 100, 100, 3200);
    a.t.down(3, 200, 100, 3210);
    a.t.up(2, 3280);
    a.t.up(3, 3290);
    expect(a.out).toEqual([]);
    a.t.down(4, 100, 100, 3300);
    expect(a.t.isPalm(4)).toBe(false);
  });

  it("fingers work again a quarter second after the pen, even if its leave event never came", () => {
    const a = track();
    a.t.pen(0);
    a.t.down(1, 100, 100, 260);
    expect(a.t.isPalm(1)).toBe(false);
  });

  it("the window follows the setting, and 0 never blocks", () => {
    const a = track();
    a.t.graceMs = 500;
    a.t.pen(0);
    a.t.down(1, 100, 100, 400);
    expect(a.t.isPalm(1)).toBe(true);
    a.t.up(1, 450);
    a.t.graceMs = 0;
    a.t.pen(1000);
    a.t.down(2, 100, 100, 1000);
    expect(a.t.isPalm(2)).toBe(false);
  });

  it("a touch that grows into a palm stops counting; a flat thumb doesn't", () => {
    const a = track();
    a.t.down(1, 100, 100, 0, 30, 30);
    a.t.move(1, 105, 100, 50, 46, 46);
    expect(a.t.isPalm(1)).toBe(false);
    a.t.move(1, 110, 100, 80, 80, 60);
    expect(a.t.isPalm(1)).toBe(true);
    expect(a.t.count).toBe(0);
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
    a.t.rejectAll();
    a.t.up(1, 100);
    a.t.up(2, 110);
    expect(a.kinds()).toContain("cancel");
    expect(a.kinds()).not.toContain("tap");
  });
});
