import { describe, expect, it } from "vitest";
import { brushHash } from "./def";
import { DEFAULT_SET_ID, brushSets } from "./defaults";
import { BrushLibrary, type LibIO } from "./library.svelte";

function memIO(text: string | null = null): LibIO & { text: string | null } {
  const io = {
    text,
    load: async () => io.text,
    save: async (t: string) => {
      io.text = t;
    },
    backup: async () => {},
  };
  return io;
}

async function fresh() {
  const lib = new BrushLibrary(memIO());
  await lib.load();
  return lib;
}

const all = (lib: BrushLibrary) => lib.sets.flatMap((s) => s.brushes);

describe("BrushLibrary", () => {
  it("seeds an empty library with the built-in set", async () => {
    const lib = await fresh();
    expect(lib.sets).toHaveLength(1);
    expect(lib.sets[0].id).toBe(DEFAULT_SET_ID);
    expect(lib.sets[0].brushes).toHaveLength(15);
    expect(lib.sets[0].brushes.every((b) => b.base === b.id)).toBe(true);
    expect(lib.find(lib.active)).toBeTruthy();
    expect(lib.quick.length).toBeGreaterThan(0);
    expect(lib.quick.length).toBeLessThanOrEqual(6);
  });

  it("duplicate then update leaves the original unchanged", async () => {
    const lib = await fresh();
    const src = "strata.fineliner";
    const before = brushHash(lib.find(src)!.def);
    const id = lib.duplicate(src);
    expect(id).not.toBe(src);
    lib.update(id, { ...lib.find(id)!.def, opacity: 0.3 });
    expect(lib.find(id)!.def.opacity).toBe(0.3);
    expect(brushHash(lib.find(src)!.def)).toBe(before);
  });

  it("reset restores the built-in def", async () => {
    const lib = await fresh();
    const builtin = brushSets()[0].brushes.find((b) => b.id === "strata.marker")!.def;
    lib.update("strata.marker", { ...builtin, opacity: 0.1 });
    lib.reset("strata.marker");
    expect(brushHash(lib.find("strata.marker")!.def)).toBe(brushHash(builtin));
  });

  it("removing the active brush moves active to its neighbour", async () => {
    const lib = await fresh();
    const ids = lib.sets[0].brushes.map((b) => b.id);
    lib.active = ids[3];
    lib.remove(ids[3]);
    expect(lib.active).toBe(ids[4]);
    lib.active = ids.at(-1)!;
    lib.remove(ids.at(-1)!);
    expect(lib.active).toBe(ids.at(-2));
    expect(lib.quick).not.toContain(ids[3]);
  });

  it("saves and reloads; removed built-ins stay removed", async () => {
    const io = memIO();
    const a = new BrushLibrary(io);
    await a.load();
    const id = a.duplicate("strata.chalk");
    a.remove("strata.airbrush");
    await a.flush();
    const b = new BrushLibrary(io);
    await b.load();
    expect(b.find(id)).toBeTruthy();
    expect(b.find("strata.airbrush")).toBeUndefined();
    expect(all(b)).toHaveLength(15);
  });

  it("moves brushes between sets", async () => {
    const lib = await fresh();
    const set = lib.addSet("Mine");
    lib.moveBrush("strata.chalk", set, 0);
    expect(lib.sets.find((s) => s.id === set)!.brushes.map((b) => b.id)).toEqual(["strata.chalk"]);
    expect(lib.sets[0].brushes.some((b) => b.id === "strata.chalk")).toBe(false);
  });

  it("drops corrupt entries on load", async () => {
    const lib = new BrushLibrary(memIO("{not json"));
    await lib.load();
    expect(all(lib)).toHaveLength(15);
  });

  it("never overwrites a library file it couldn't read", async () => {
    let saved = 0;
    const lib = new BrushLibrary({ ...memIO(), load: () => Promise.reject(new Error("locked")), save: async () => void saved++ });
    await lib.load();
    lib.duplicate(lib.active);
    await lib.flush();
    expect(saved).toBe(0);
    expect(lib.readOnly).toBe(true);
  });

  it("backs up a corrupt library file, then starts a fresh one", async () => {
    const io = memIO("{not json");
    const backups: (string | null)[] = [];
    const lib = new BrushLibrary({ ...io, backup: async () => void backups.push(io.text) });
    await lib.load();
    await lib.flush();
    expect(backups).toEqual(["{not json"]);
    expect(lib.readOnly).toBe(false);
    expect(JSON.parse(io.text!).sets.length).toBeGreaterThan(0);
  });
});
