import { describe, expect, it } from "vitest";
import { MemFs } from "./fs";
import { WebLibrary, shownTitle } from "./library";
import { writeStrata } from "./strata";

const note = (title: string, pages = 1) =>
  writeStrata({
    manifest: { formatVersion: 5, appVersion: "t", title, pages: Array.from({ length: pages }, (_, i) => `p${i}`), thumbnails: { p0: "thumbs/p0.png" }, modified: 1, docId: "d", revisions: [] },
    doc: new Uint8Array([1, 2]),
    files: new Map([["thumbs/p0.png", new Uint8Array([7, 7])]]),
  });

async function setup() {
  const fs = new MemFs();
  const lib = new WebLibrary(fs);
  await fs.write("/Strata/Trip.strata", await note("Trip", 2));
  await fs.write("/Strata/School/Physics.strata", await note("Physics"));
  return { fs, lib };
}

describe("web library", () => {
  it("lists folders and notes with titles, pages and thumbnails; skips hidden files", async () => {
    const { fs, lib } = await setup();
    await fs.write("/Strata/.strata-keys.json", new Uint8Array([1]));
    await fs.write("/Strata/broken.strata", new Uint8Array([1, 2, 3]));
    const l = await lib.scan();
    expect(l.folders.map((f) => f.name)).toEqual(["School"]);
    expect(l.notes.map((n) => [n.title, n.pages, n.thumb, !!n.error])).toEqual([
      ["Physics", 1, "thumbs/p0.png", false],
      ["Trip", 2, "thumbs/p0.png", false],
      ["broken", 0, null, true],
    ]);
    expect([...(await lib.entry("/Strata/Trip.strata", "thumbs/p0.png"))]).toEqual([7, 7]);
  });

  it("keeps pins and tags through a rename and a move, numbering clashes", async () => {
    const { fs, lib } = await setup();
    await lib.setNote("/Strata/Trip.strata", { pinned: true, tags: ["a", " a", "b"] });
    const renamed = await lib.rename("/Strata/Trip.strata", "Holiday");
    expect(renamed).toBe("/Strata/Holiday.strata");
    await fs.write("/Strata/School/Holiday.strata", await note("Holiday"));
    const [[, to]] = await lib.move([renamed], "/Strata/School");
    expect(to).toBe("/Strata/School/Holiday 2.strata");
    const n = (await lib.scan()).notes.find((x) => x.path === to)!;
    expect([n.title, n.pinned, n.tags]).toEqual(["Holiday", true, ["a", "b"]]);
    await expect(lib.move(["/Strata/School"], "/Strata/School")).rejects.toThrow("inside itself");
    await expect(lib.rename("/Strata/.trash", "x")).rejects.toThrow("not in the notes folder");
  });

  it("bins and restores notes and folders, and purges", async () => {
    const { lib } = await setup();
    await lib.setNote("/Strata/Trip.strata", { pinned: true });
    await lib.trash(["/Strata/Trip.strata", "/Strata/School"]);
    expect((await lib.scan()).notes).toEqual([]);
    const bin = await lib.bin();
    expect(bin.map((b) => b.name).sort()).toEqual(["School", "Trip.strata"]);
    const trip = bin.find((b) => b.name === "Trip.strata")!;
    expect(await lib.restore([trip.id])).toEqual(["/Strata/Trip.strata"]);
    expect((await lib.scan()).notes[0].pinned).toBe(true);
    await lib.purge([bin.find((b) => b.isDir)!.id]);
    expect(await lib.bin()).toEqual([]);
  });

  it("finds a free name for a new note, or replaces one into the bin", async () => {
    const { lib } = await setup();
    expect(await lib.newNotePath("Trip", null, false)).toBe("/Strata/Trip 2.strata");
    expect(await lib.newNotePath("a/b", "/Strata/School", false)).toBe("/Strata/School/a-b.strata");
    expect(await lib.newNotePath("Trip", null, true)).toBe("/Strata/Trip.strata");
    expect((await lib.bin()).map((b) => b.name)).toEqual(["Trip.strata"]);
  });

  it("shows titles like the native side", () => {
    expect(shownTitle("Trip 2", "Trip")).toBe("Trip");
    expect(shownTitle("Renamed", "Trip")).toBe("Renamed");
    expect(shownTitle("Trip", "")).toBe("Trip");
  });
});
