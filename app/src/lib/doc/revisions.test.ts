import { describe, expect, it } from "vitest";
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import { NoteDoc } from "./note";
import { copySource, freePath, listRevisions, revisionCopyName } from "./revisions";

let n = 0;
const stroke = () =>
  buildStroke({ id: `s${n++}`, brush: "", def: LEGACY.pen, color: "#22282A", size: 4, pressure: DEFAULT_PRESSURE, points: [0, 0, 0.5, 0, 0, 0, 9, 9, 0.5, 0, 0, 8] });

describe("revisions", () => {
  it("lists snapshots sorted with device or null", () => {
    const d = NoteDoc.create();
    const files = new Map<string, Uint8Array>([
      ["snapshots/300.ysnap", d.snapshot()],
      ["snapshots/100.ysnap", d.snapshot()],
      ["assets/x.png", new Uint8Array()],
    ]);
    const list = listRevisions(files, [{ ms: 100, device: "tablet" }]);
    expect(list.map((r) => [r.ms, r.device])).toEqual([
      [100, "tablet"],
      [300, null],
    ]);
  });

  it("atSnapshot shows the past strokes", () => {
    const d = NoteDoc.create();
    d.addStrokes(0, [stroke()]);
    const snap = d.snapshot();
    d.addStrokes(0, [stroke(), stroke()]);
    const past = d.atSnapshot(snap);
    expect(past.strokes(0).length).toBe(1);
    expect(d.strokes(0).length).toBe(3);
  });

  it("restoreFrom matches the past state and one undo reverts it", () => {
    const d = NoteDoc.create();
    d.addStrokes(0, [stroke()]);
    d.addPage(1);
    const snap = d.snapshot();
    const before = JSON.stringify(d.pages.toJSON());
    d.undo.stopCapturing();
    d.addStrokes(1, [stroke()]);
    d.addPage(2);
    d.movePage(2, 0);
    d.setSetup({ template: "grid" });
    d.undo.stopCapturing();
    const now = JSON.stringify(d.pages.toJSON());
    const setupNow = JSON.stringify(d.setupMap.toJSON());

    d.restoreFrom(d.atSnapshot(snap));
    expect(JSON.stringify(d.pages.toJSON())).toBe(before);
    expect(d.setup.template).not.toBe("grid");

    d.undo.undo();
    expect(JSON.stringify(d.pages.toJSON())).toBe(now);
    expect(JSON.stringify(d.setupMap.toJSON())).toBe(setupNow);
  });

  it("restoreFrom leaves identical pages untouched (same Y.Map instances)", () => {
    const d = NoteDoc.create();
    d.addStrokes(0, [stroke()]);
    d.addPage(1);
    const snap = d.snapshot();
    const [p0, p1] = d.pages.toArray();
    d.addStrokes(1, [stroke()]);
    d.restoreFrom(d.atSnapshot(snap));
    expect(d.pages.get(0)).toBe(p0); // unchanged: kept
    expect(d.pages.get(1)).not.toBe(p1); // changed: replaced by the past page
    expect(d.strokes(1).length).toBe(0);
  });

  it("revisionCopyName format", () => {
    expect(revisionCopyName("Trip", new Date(2026, 11, 8, 14, 32).getTime())).toBe("Trip (8 Dec 14-32)");
    expect(revisionCopyName("Log", new Date(2026, 0, 3, 9, 5).getTime())).toBe("Log (3 Jan 09-05)");
  });

  it("save as copy of a revision has fresh docId and history starting at that state", () => {
    const d = NoteDoc.create();
    d.addStrokes(0, [stroke()]);
    const snap = d.snapshot();
    d.addStrokes(0, [stroke()]);
    const files = new Map<string, Uint8Array>([
      ["snapshots/1.ysnap", snap],
      ["assets/a.png", new Uint8Array([1])],
    ]);
    const c = copySource(d.atSnapshot(snap), files);
    expect(c.docId).toBe("");
    expect(c.revisions).toEqual([]);
    expect([...c.files.keys()]).toEqual(["assets/a.png"]);
    expect(NoteDoc.load(c.doc.encode()).strokes(0).length).toBe(1);
  });
});

describe("freePath", () => {
  it("adds a number when the name is taken", () => {
    const taken = new Set(["/n/Trip (8 Dec 14-32).strata", "/n/Trip (8 Dec 14-32) 2.strata"]);
    expect(freePath("/n/", "Trip (8 Dec 14-32)", (p) => taken.has(p))).toBe("/n/Trip (8 Dec 14-32) 3.strata");
    expect(freePath("/n/", "Other", (p) => taken.has(p))).toBe("/n/Other.strata");
  });
});
