import type { DrawGroup } from "./renderer";

/** Above this many stamps a full rebuild is spread over frames instead of drawn at once. */
export const SYNC_COST = 150_000;

/** A queue of work run in time-boxed slices, one per animation frame. */
export class Slicer<T> {
  private at = 0;
  constructor(
    private queue: T[],
    private now: () => number = () => performance.now(),
  ) {}

  /** Adds work that arrived mid-job (a stroke committed meanwhile); it runs after the queue. */
  push(x: T) {
    this.queue.push(x);
  }

  /** Drops the remaining work. */
  clear() {
    this.queue = [];
    this.at = 0;
  }

  get done(): boolean {
    return this.at >= this.queue.length;
  }

  /** Runs work until `budgetMs` is spent (at least one item); true once the queue is empty. */
  step(budgetMs: number, run: (x: T) => void): boolean {
    const t0 = this.now();
    while (!this.done) {
      run(this.queue[this.at++]);
      if (this.now() - t0 >= budgetMs) break;
    }
    return this.done;
  }
}

/** Stamps a set of groups would draw: what a full rebuild costs, roughly. */
export function estimateCost(groups: Iterable<DrawGroup>): number {
  let n = 0;
  for (const g of groups) for (const it of g.items) n += it.count;
  return n;
}
