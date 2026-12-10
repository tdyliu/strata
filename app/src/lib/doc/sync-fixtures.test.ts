// Cross-checks the Rust (yrs) note merge in crates/strata-sync against Yjs.
// `STRATA_MAKE_FIXTURES=1 pnpm vitest run sync-fixtures` regenerates the inputs; the Rust tests
// (`STRATA_BLESS=1 cargo test -p strata-sync merge`) write merged-by-rust.yjs, which this file reads back.
// @ts-expect-error Node built-in; tests only
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
// @ts-expect-error Node built-in; tests only
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import { NoteDoc } from "./note";

declare const process: { env: Record<string, string | undefined> };
declare const __dirname: string;
const DIR: string = resolve(__dirname, "../../../../crates/strata-sync/tests/fixtures");
const at = (n: string): string => resolve(DIR, n);
const mk = (color: string) =>
  buildStroke({ id: "x", brush: "", def: LEGACY.pen, color, size: 4, pressure: DEFAULT_PRESSURE, points: [0, 0, 0.5, 0, 0, 0, 10, 10, 0.5, 0, 0, 8] });

/** Page ids in order and stroke count per page. */
function shape(d: NoteDoc) {
  return { pages: d.pageIds, strokes: d.pageIds.map((_, i) => d.strokes(i).length) };
}

describe.runIf(process.env.STRATA_MAKE_FIXTURES)("make sync fixtures", () => {
  it("writes base, two divergent edits, an unrelated note and the Yjs merge result", () => {
    mkdirSync(DIR, { recursive: true });
    const base = NoteDoc.create();
    base.addPage(1);
    base.addStrokes(0, [mk("#111111"), mk("#222222")]);
    const baseU = base.encode();
    const a = NoteDoc.load(baseU);
    a.addStrokes(0, [mk("#aa0000")]);
    a.addPage(2);
    a.setSetup({ template: "lined" });
    const b = NoteDoc.load(baseU);
    b.deleteStrokes(0, [b.strokes(0).get(0).get("id") as string]);
    b.addStrokes(1, [mk("#00bb00"), mk("#0000cc")]);
    const other = NoteDoc.create();
    other.addStrokes(0, [mk("#999999")]);
    const merged = NoteDoc.load(Y.mergeUpdates([a.encode(), b.encode()]));
    writeFileSync(at("base.yjs"), baseU);
    writeFileSync(at("a.yjs"), a.encode());
    writeFileSync(at("b.yjs"), b.encode());
    writeFileSync(at("other.yjs"), other.encode());
    writeFileSync(at("expected.json"), JSON.stringify({ ...shape(merged), template: merged.setup.template }, null, 2) + "\n");
  });
});

describe("Rust merge read back by Yjs", () => {
  it("JS opens the Rust-merged note with the expected pages and strokes", () => {
    const expected = JSON.parse(readFileSync(at("expected.json"), "utf8"));
    expect(existsSync(at("merged-by-rust.yjs")), "run STRATA_BLESS=1 cargo test -p strata-sync merge").toBe(true);
    const d = NoteDoc.load(new Uint8Array(readFileSync(at("merged-by-rust.yjs"))));
    expect({ ...shape(d), template: d.setup.template }).toEqual(expected);
  });

  it("merge_adds_marker_readable_by_js: the Rust snapshot rebuilds the merged state", () => {
    const expected = JSON.parse(readFileSync(at("expected.json"), "utf8"));
    const full = new Y.Doc({ gc: false });
    Y.applyUpdate(full, new Uint8Array(readFileSync(at("merged-by-rust.yjs"))));
    const snap = Y.decodeSnapshot(new Uint8Array(readFileSync(at("marker-by-rust.ysnap"))));
    const past = Y.createDocFromSnapshot(full, snap);
    const d = NoteDoc.load(Y.encodeStateAsUpdate(past));
    expect(shape(d)).toEqual({ pages: expected.pages, strokes: expected.strokes });
  });
});
