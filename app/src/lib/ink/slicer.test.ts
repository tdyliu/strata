import { describe, expect, it } from "vitest";
import type { DrawGroup, DrawItem } from "./renderer";
import { Slicer, estimateCost } from "./slicer";

/** A fake clock: every run costs 2 ms. */
function rig(n: number) {
  let t = 0;
  const ran: number[] = [];
  const s = new Slicer(Array.from({ length: n }, (_, i) => i), () => t);
  const run = (x: number) => {
    ran.push(x);
    t += 2;
  };
  return { s, ran, run };
}

describe("Slicer", () => {
  it("runs until the budget is spent", () => {
    const { s, ran, run } = rig(10);
    expect(s.step(6, run)).toBe(false);
    expect(ran).toEqual([0, 1, 2]);
  });

  it("finishes and reports done", () => {
    const { s, ran, run } = rig(10);
    let steps = 0;
    while (!s.step(6, run)) steps++;
    expect(steps).toBe(3);
    expect(ran).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(s.done).toBe(true);
  });

  it("always makes progress, even past the budget", () => {
    const { s, ran, run } = rig(2);
    s.step(0, run);
    expect(ran).toEqual([0]);
  });

  it("appended items draw after the queue", () => {
    const { s, ran, run } = rig(4);
    s.step(4, run);
    s.push(99);
    while (!s.step(4, run));
    expect(ran).toEqual([0, 1, 2, 3, 99]);
  });

  it("cancel discards the job", () => {
    const { s, ran, run } = rig(4);
    s.clear();
    expect(s.step(6, run)).toBe(true);
    expect(ran).toEqual([]);
  });
});

describe("estimateCost", () => {
  const item = (count: number) => ({ count }) as DrawItem;
  it("sums stamps over every group", () => {
    const groups: DrawGroup[] = [
      { opacity: 1, items: [item(100), item(50)] },
      { opacity: 0.5, items: [item(25)] },
    ];
    expect(estimateCost(groups)).toBe(175);
  });
});
