/**
 * An op is a sequence of single-stroke inserts or removals, applied in order.
 * Each index is the position at the moment of that step, so the inverse is the
 * reversed sequence with the opposite kind.
 */
export interface Op<S> {
  kind: "add" | "remove";
  items: { stroke: S; index: number }[];
}

export interface Page<S> {
  strokes: S[];
}

export function apply<S>(page: Page<S>, op: Op<S>): void {
  for (const { stroke, index } of op.items) {
    if (op.kind === "add") page.strokes.splice(index, 0, stroke);
    else if (page.strokes[index] === stroke) page.strokes.splice(index, 1);
    else throw new Error("history out of sync with page");
  }
}

export function invert<S>(op: Op<S>): Op<S> {
  return { kind: op.kind === "add" ? "remove" : "add", items: [...op.items].reverse() };
}

/** Records ops that the caller has already applied. */
export class History<S> {
  private done: Op<S>[] = [];
  private undone: Op<S>[] = [];

  constructor(readonly limit = 500) {}

  get canUndo() {
    return this.done.length > 0;
  }
  get canRedo() {
    return this.undone.length > 0;
  }

  record(op: Op<S>): void {
    this.done.push(op);
    if (this.done.length > this.limit) this.done.shift();
    this.undone = [];
  }

  undo(page: Page<S>): boolean {
    const op = this.done.pop();
    if (!op) return false;
    apply(page, invert(op));
    this.undone.push(op);
    return true;
  }

  redo(page: Page<S>): boolean {
    const op = this.undone.pop();
    if (!op) return false;
    apply(page, op);
    this.done.push(op);
    return true;
  }
}
