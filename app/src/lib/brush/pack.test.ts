import { describe, expect, it } from "vitest";
import { BrushLibrary } from "./library.svelte";
import { packOf } from "./pack";

const io = () => ({ text: null as string | null, load: async () => null, save: async () => {}, backup: async () => {} });
const SHA = "ab".repeat(32);

describe("brush packs", () => {
  it("exports the chosen sets with the images they use", async () => {
    const lib = new BrushLibrary(io());
    await lib.load();
    const def = lib.find("strata.chalk")!.def;
    lib.update("strata.chalk", { ...def, tip: { ...def.tip, image: SHA }, grain: { ...def.grain, image: SHA } });
    const { json, assets } = packOf(lib, [lib.sets[0].id]);
    expect(JSON.parse(json).sets[0].brushes).toHaveLength(15);
    expect(assets).toEqual([SHA]);
  });

  it("imports sets under new ids and skips invalid brushes", async () => {
    const lib = new BrushLibrary(io());
    await lib.load();
    const { json } = packOf(lib, [lib.sets[0].id]);
    const pack = JSON.parse(json);
    pack.sets[0].brushes.push({ id: "bad", def: { v: 99 } });
    const added = lib.importSets(JSON.stringify(pack));
    expect(added).toBe(15);
    expect(lib.sets).toHaveLength(2);
    expect(lib.sets[1].id).not.toBe(lib.sets[0].id);
    expect(lib.sets[1].brushes.every((b) => b.base === null && !b.id.startsWith("strata."))).toBe(true);
  });

  it("exports a single brush when asked", async () => {
    const lib = new BrushLibrary(io());
    await lib.load();
    const { json } = packOf(lib, [lib.sets[0].id], ["strata.chalk"]);
    expect(JSON.parse(json).sets[0].brushes.map((b: { id: string }) => b.id)).toEqual(["strata.chalk"]);
  });

  it("imports nothing from junk", async () => {
    const lib = new BrushLibrary(io());
    await lib.load();
    expect(lib.importSets("nope")).toBe(0);
    expect(lib.sets).toHaveLength(1);
  });
});
