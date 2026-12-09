import { describe, expect, it } from "vitest";
import { exporters, pageFileNames, registerExporter, type Exporter } from "./registry";

const fake = (id: string, label = id): Exporter => ({ id, label, ext: "x", perPage: false, run: async () => [] });

describe("exporter registry", () => {
  it("registerExporter keeps insertion order and replaces by id", () => {
    const before = exporters().length;
    registerExporter(fake("test.a"));
    registerExporter(fake("test.b"));
    registerExporter(fake("test.a", "A again"));
    const mine = exporters().slice(before);
    expect(mine.map((e) => [e.id, e.label])).toEqual([
      ["test.a", "A again"],
      ["test.b", "test.b"],
    ]);
  });

  it("per-page names are title-n.ext", () => {
    expect(pageFileNames("C:/out/Trip.png", 1)).toEqual(["C:/out/Trip.png"]);
    expect(pageFileNames("C:/out/Trip.png", 3)).toEqual(["C:/out/Trip-1.png", "C:/out/Trip-2.png", "C:/out/Trip-3.png"]);
    expect(pageFileNames("/home/a.b/Notes", 2)).toEqual(["/home/a.b/Notes-1", "/home/a.b/Notes-2"]);
  });
});
