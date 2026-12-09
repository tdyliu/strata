import { describe, expect, it } from "vitest";
import { NoteDoc } from "../doc/note";
import { makePdf } from "./fixtures";
import { fieldValue, pageFields, setField } from "./forms";
import { openPdf, PT } from "./pdfjs";

describe("forms", () => {
  it("pageFields finds text, checkbox, radio and choice fields with page-local rects", async () => {
    const pdf = await openPdf(await makePdf({ form: true }));
    const fields = await pageFields(await pdf.getPage(1), 0);
    await pdf.loadingTask.destroy();
    const by = (n: string) => fields.filter((f) => f.name === n);
    expect(by("name")[0].type).toBe("text");
    expect(by("agree")[0].type).toBe("checkbox");
    expect(by("size").map((f) => [f.type, f.exportValue])).toEqual([
      ["radio", "small"],
      ["radio", "large"],
    ]);
    expect(by("color")[0]).toMatchObject({ type: "choice", options: ["red", "blue"] });
    const [x, y, w, h] = by("name")[0].rect;
    // pdf-lib pads widget rects by half the 1 pt border.
    const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1.5);
    near(x, 72 * PT);
    near(y, (792 - 524) * PT);
    near(w, 200 * PT);
    near(h, 24 * PT);
  });

  it("setField is undoable", () => {
    const d = NoteDoc.create();
    setField(d, 0, "name", "Ada");
    setField(d, 0, "agree", true);
    expect([fieldValue(d, 0, "name"), fieldValue(d, 0, "agree")]).toEqual(["Ada", true]);
    d.undo.undo();
    expect(fieldValue(d, 0, "agree")).toBeUndefined();
    expect(fieldValue(d, 0, "name")).toBe("Ada");
  });

  it("fields survive encode/load and stay per page", () => {
    const d = NoteDoc.create();
    d.addPage(1);
    setField(d, 0, "name", "Ada");
    const e = NoteDoc.load(d.encode());
    expect(fieldValue(e, 0, "name")).toBe("Ada");
    expect(fieldValue(e, 1, "name")).toBeUndefined();
  });
});
