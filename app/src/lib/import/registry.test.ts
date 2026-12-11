import { describe, expect, it } from "vitest";
import { IMPORT_EXTS, importTitle, importerFor, importerForBytes, registerImporter } from "./registry";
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

describe("finding an importer", () => {
  it("strips the importer's extension from the title", () => {
    expect(importTitle(String.raw`C:\notes\Lecture.rnote`, ["rnote"])).toBe("Lecture");
    expect(importTitle("/a/From Xournal.XOPP", ["xopp", "xoj"])).toBe("From Xournal");
  });
  it("recognises a file by its bytes when the path has no extension (Android content URIs)", async () => {
    await import("./builtins");
    const gz = async (t: string) => new Uint8Array(await new Response(new Blob([t]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
    expect((await importerForBytes(await gz("<?xml version='1.0'?><xournal fileversion='4'>")))?.id).toBe("xopp");
    expect((await importerForBytes(await gz('{"version":"0.15.0","data":{}}')))?.id).toBe("rnote");
    expect((await importerForBytes(new Uint8Array([80, 75, 3, 4])))).toBeNull();
  });
});
