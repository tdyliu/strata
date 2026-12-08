import { describe, expect, it } from "vitest";
import { NoteDoc } from "./note";
import { DEFAULT_SETUP } from "./paper";
import { pageThumb } from "./thumbs";

describe("pageThumb", () => {
  it("doesn't throw for a page deleted while thumbnails were being made", async () => {
    const doc = NoteDoc.create();
    doc.addPage(1);
    const gone = doc.pages.get(1);
    doc.deletePages([1]);
    await expect(pageThumb(gone, DEFAULT_SETUP)).resolves.toBeInstanceOf(Uint8Array);
  });
});
