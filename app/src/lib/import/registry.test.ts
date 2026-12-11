import { describe, expect, it } from "vitest";
import { IMPORT_EXTS, importerFor, registerImporter } from "./registry";
import { report, widthsToPressure } from "./map";

describe("importer registry", () => {
  registerImporter({ id: "fake", label: "Fake", exts: ["fake"], run: async () => ({}) as never });

  it("finds an importer by extension, any case, any folder", () => {
    expect(importerFor("a/B.FAKE")?.id).toBe("fake");
    expect(importerFor("C:\\x\\y.fake")?.id).toBe("fake");
  });
  it("has none for other files", () => {
    expect(importerFor("x.txt")).toBeNull();
    expect(importerFor("x.strata")).toBeNull();
  });
  it("offers Strata's own files and every importer's in the picker", () => {
    expect(IMPORT_EXTS()).toEqual(expect.arrayContaining(["strata", "pdf", "fake"]));
  });
});

describe("import mapping", () => {
  it("turns per-point widths into a size and pressures", () => {
    expect(widthsToPressure([1, 2, 4])).toEqual({ size: 4, pressures: [0.25, 0.5, 1] });
    expect(widthsToPressure([3])).toEqual({ size: 3, pressures: [1] });
  });
  it("reports pages and skipped items", () => {
    expect(report({ pages: 3, skipped: 2, notes: [] })).toBe("Imported 3 pages; skipped 2 items Strata can't show yet.");
    expect(report({ pages: 1, skipped: 0, notes: ["Page 2 used a separate PDF."] })).toBe("Imported 1 page. Page 2 used a separate PDF.");
  });
});
