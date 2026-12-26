import { describe, expect, it } from "vitest";
import { palettes } from "../color.svelte";
import { NoteDoc, readPoints } from "../doc/note";
import { template } from "../doc/templates";
import { exporters } from "../export/registry";
import { importerFor } from "../import/registry";
import { strokeFrom } from "../import/map";
import { writeZip } from "../web/zip";
import { examples } from "./examples";
import { makePackage, parseManifest, readPackage } from "./manifest";
import { applyEdits, fileFrom, noteFrom, pagesFor, readPictures, type Given } from "./note";
import { PluginStore, type PluginStorage } from "./store.svelte";

const enc = (s: string) => new TextEncoder().encode(s);
const base = { apiVersion: 1, id: "demo", name: "Demo", version: "1.0.0" };
const cmd = { ...base, permissions: ["read", "edit"], commands: [{ id: "go", label: "Go" }] };

describe("plugin packages", () => {
  it("reads a zip, with or without a folder around it", async () => {
    for (const dir of ["", "demo/"]) {
      const zip = await writeZip([[`${dir}plugin.json`, enc(JSON.stringify(cmd)), false], [`${dir}main.js`, enc("strata.command('go', () => {})"), false]]);
      const p = await readPackage(zip);
      expect(p.manifest.commands).toEqual([{ id: "go", label: "Go", keys: [], scope: "page", fields: [], defaults: {}, tool: false }]);
      expect(p.code).toContain("strata.command");
    }
  });

  it("refuses what isn't a plugin, a newer API, and code that's missing", async () => {
    await expect(readPackage(enc("hello, this is not a zip file"))).rejects.toThrow("isn't a Strata plugin");
    await expect(readPackage(await writeZip([["a.txt", enc("a"), false]]))).rejects.toThrow("no plugin.json");
    expect(() => parseManifest({ ...base, apiVersion: 3 })).toThrow("newer version");
    expect(() => makePackage(JSON.stringify(cmd), " ")).toThrow("no main.js");
    expect(() => makePackage("{", "")).toThrow("plugin.json");
  });

  it("refuses an entry that inflates past the limit", async () => {
    const bomb = await writeZip([["plugin.json", new Uint8Array(3 << 20).fill(32), false]]);
    expect(bomb.length).toBeLessThan(20_000);
    await expect(readPackage(bomb)).rejects.toThrow("too big");
  });

  it("checks every field", () => {
    const no = (extra: object) => expect(() => parseManifest({ ...base, ...extra }));
    no({ id: "../x" }).toThrow("id");
    no({ permissions: ["network"] }).toThrow("permissions");
    no({ commands: [{ id: "go", label: "Go" }] }).toThrow("permission");
    no({ exporters: [{ id: "e", label: "E", ext: "txt" }] }).toThrow("read");
    no({ importers: [{ id: "i", label: "I", exts: ["strata"] }] }).toThrow("extension");
    no({ templates: [{ id: "t", label: "T", grid: 0.001 }] }).toThrow("grid");
    no({ templates: [{ id: "t", label: "T", staff: { gap: 10, every: 1, top: 0 } }] }).toThrow("every");
    no({ templates: [{ id: "t", label: "T" }, { id: "t", label: "U" }] }).toThrow("share an id");
    no({ palettes: [{ id: "p", name: "P", colors: ["red"] }] }).toThrow("colours");
    // Characters that could disguise a name in the prompt are dropped.
    expect(parseManifest({ ...base, name: "Good\u202egnp" }).name).toBe("Good gnp");
  });

  it("reads a command's options and tools, from version 2 on", () => {
    const base = { id: "x", name: "X", version: "1", permissions: ["read", "edit"] };
    const go = { id: "go", label: "Go", tool: true, fields: [{ key: "n", label: "N", kind: "range", min: 2, max: 9 }, { key: "b", label: "B", kind: "toggle" }], defaults: { n: 5, b: "yes" } };
    const m = parseManifest({ ...base, apiVersion: 2, commands: [go] });
    expect(m.commands[0]).toMatchObject({ tool: true, defaults: { n: 5, b: false }, fields: [{ kind: "range", min: 2, max: 9, step: 1 }, { kind: "toggle" }] });
    expect(parseManifest({ ...base, apiVersion: 1, commands: [{ id: "go", label: "Go" }] }).commands[0]).toMatchObject({ tool: false, fields: [] });
    expect(() => parseManifest({ ...base, apiVersion: 1, commands: [go] })).toThrow("apiVersion");
    expect(() => parseManifest({ ...base, apiVersion: 1, permissions: ["pictures"] })).toThrow("apiVersion");
    expect(() => parseManifest({ ...base, apiVersion: 2, permissions: ["edit"], commands: [go] })).toThrow("tool");
    expect(() => parseManifest({ ...base, apiVersion: 2, permissions: ["toString"] })).toThrow("permissions");
  });

  it("the bundled examples are valid", () => {
    expect(examples.map((e) => e.manifest.id).sort()).toEqual(["arrows", "graph-tools", "picture-tools", "study-pages", "text-files"]);
  });
});

function note() {
  const doc = NoteDoc.create();
  const [a, b] = doc.addStrokes(0, [0, 50].map((y) => strokeFrom({ points: [[10, y, 0.5], [20, y, 0.6], [30, y, 0.7]], color: "#112233", size: 3, tool: "pen" })));
  const text = doc.addItem(0, { kind: "text", text: "Hello", style: { font: "sans", size: 16, color: "#000000", align: "left", bold: false, italic: false }, x: 100, y: 100, w: 80, h: 21, rot: 0, opacity: 1 });
  doc.undo.clear();
  const given: Given = { pages: new Map([[0, doc.pageIds[0]]]), page: 0 };
  return { doc, a, b, text, given };
}

describe("plugin edits", () => {
  it("shows a plugin the page's ink and text, and only sizes without permission", () => {
    const { doc, a, text } = note();
    const [p] = pagesFor(doc, [0]);
    expect(p.width).toBe(794);
    expect(p.strokes[0]).toEqual({ id: a, points: [[10, 0, 0.5], [20, 0, 0.6], [30, 0, 0.7]], color: "#112233", size: 3, tool: "pen" });
    expect(p.texts[0]).toMatchObject({ id: text, x: 60, y: 89.5, text: "Hello", size: 16 });
    expect(pagesFor(doc, [0], false)[0]).toMatchObject({ width: 794, strokes: [], texts: [] });
  });

  it("gives pictures only to a plugin that may see them, and lets it add, move and remove them", async () => {
    const { doc, a, given } = note();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    const id = doc.addItem(0, { kind: "image", asset: "aa", ext: "png", x: 100, y: 100, w: 40, h: 20, rot: 0, opacity: 1 });
    expect(pagesFor(doc, [0])[0].images).toEqual([]);
    const file = (n: string) => (n === "aa.png" ? png : undefined);
    expect(pagesFor(doc, [0], false, file)[0]).toMatchObject({ strokes: [], texts: [], images: [{ id, x: 80, y: 90, w: 40, h: 20, type: "image/png", bytes: png }] });
    expect(pagesFor(doc, [0], true, undefined, a)[0]).toMatchObject({ strokes: [{ id: a }], texts: [], images: [] });

    // Without the permission, a guessed id changes nothing.
    applyEdits(doc, given, { remove: [id] }, true);
    const answer = { images: [{ x: 0, y: 0, w: 10, h: 10, bytes: png }], update: [{ id, x: 0, w: 80 }] };
    applyEdits(doc, { ...given, pictures: true, added: await readPictures(answer) }, answer, true);
    const boxes = () => pagesFor(doc, [0], true, file)[0].images.map((i) => [i.x, i.y, i.w, i.h]);
    expect(boxes()).toEqual([[0, 90, 80, 20], [0, 0, 10, 10]]);
    applyEdits(doc, { ...given, pictures: true }, { remove: [id] }, true);
    expect(boxes()).toEqual([[0, 0, 10, 10]]);
    await expect(readPictures({ images: [{ x: 0, y: 0, w: 1, h: 1, bytes: new Uint8Array(9) }] })).rejects.toThrow("PNG or JPEG");
    await expect(readPictures({ images: [{ x: 0, y: 0, w: 1, h: 1, bytes: "x" }] })).rejects.toThrow("Uint8Array");
  });

  it("a new stroke can copy another's brush", () => {
    const { doc, given } = note();
    const marker = doc.addStrokes(0, [strokeFrom({ points: [[0, 0, 1], [9, 9, 1]], color: "#112233", size: 3, tool: "highlighter" })])[0];
    applyEdits(doc, given, { strokes: [{ points: [[0, 0], [5, 5]], like: marker }, { points: [[0, 0], [5, 5]], like: "gone" }] }, true);
    const [pen, , source, copy, plain] = doc.strokes(0).toArray().map((m) => m.get("brush"));
    expect(source).not.toBe(pen);
    expect([copy, plain]).toEqual([source, pen]);
  });

  it("adds, updates and removes in one undo step", () => {
    const { doc, a, b, text, given } = note();
    const before = JSON.stringify(doc.pages.get(0).toJSON());
    const said = applyEdits(
      doc,
      given,
      {
        message: "Done",
        strokes: [{ points: [[0, 0], [5, 5]], color: "#ff0000" }],
        texts: [{ x: 10, y: 10, text: "New" }],
        update: [{ id: a, points: [[11, 1, 1], [21, 1, 1], [31, 1, 1]], color: "#445566", size: 5 }, { id: text, text: "Bye" }],
        remove: [b],
      },
      true,
    );
    expect(said).toBe("Done");
    const strokes = doc.strokes(0).toArray();
    expect(strokes).toHaveLength(2);
    expect(strokes[0].toJSON()).toMatchObject({ id: a, color: "#445566", size: 5 });
    expect(readPoints(strokes[0]).slice(0, 2)).toEqual([11, 1]);
    expect(pagesFor(doc, [0])[0].texts.map((t) => t.text)).toEqual(["Bye", "New"]);
    doc.undo.undo();
    expect(JSON.stringify(doc.pages.get(0).toJSON())).toBe(before);
    expect(doc.undo.undoStack).toHaveLength(0);
  });

  it("leaves the note alone when any part of the answer is wrong", () => {
    const { doc, a, given } = note();
    const before = JSON.stringify(doc.pages.get(0).toJSON());
    const wrong = (answer: unknown) => expect(() => applyEdits(doc, given, answer, true));
    wrong({ remove: [a], strokes: [{ points: [[Number.NaN, 0]] }] }).toThrow("x must be a number");
    wrong({ remove: [a], strokes: [{ points: [[0, 0]], page: 7 }] }).toThrow("page 7");
    wrong({ strokes: [{ points: [[0, 0]], color: "javascript:" }] }).toThrow("colour");
    wrong({ texts: [{ x: 0, y: 0, text: "a".repeat(400) }] }).toThrow("word");
    wrong({ texts: [{ x: 0, y: 0, text: "\n".repeat(30_000) }] }).toThrow("text box");
    wrong({ strokes: "x" }).toThrow("isn't a list");
    wrong({ strokes: Array(30_000).fill({}) }).toThrow("too many");
    wrong({ strokes: [null] }).toThrow("isn't an object");
    wrong({ update: [{ id: a, points: [] }] }).toThrow("no points");
    expect(JSON.stringify(doc.pages.get(0).toJSON())).toBe(before);
  });

  it("refuses edits without the permission, but passes a message on", () => {
    const { doc, a, given } = note();
    expect(() => applyEdits(doc, given, { remove: [a] }, false)).toThrow("no permission");
    expect(applyEdits(doc, given, { message: "2 strokes" }, false)).toBe("2 strokes");
    expect(applyEdits(doc, given, undefined, false)).toBe("");
    expect(doc.strokes(0)).toHaveLength(2);
  });

  it("never touches locked layers", () => {
    const { doc, a, given } = note();
    doc.setLayer(0, doc.layers(0)[0].id, { locked: true });
    expect(() => applyEdits(doc, given, { strokes: [{ points: [[0, 0]] }] }, true)).toThrow("locked");
    applyEdits(doc, given, { remove: [a] }, true);
    expect(doc.strokes(0)).toHaveLength(2);
    const top = doc.addLayer(0);
    applyEdits(doc, given, { strokes: [{ points: [[0, 0]] }] }, true);
    expect(doc.strokes(0).get(2).get("layer")).toBe(top);
  });

  it("finds its page again after pages moved", () => {
    const { doc, a, given } = note();
    doc.addPage(0);
    applyEdits(doc, given, { remove: [a], strokes: [{ points: [[0, 0], [1, 1]] }] }, true);
    expect(doc.strokes(0)).toHaveLength(0);
    expect(doc.strokes(1)).toHaveLength(2);
  });

  it("builds an imported note and refuses a broken one", async () => {
    const { doc, notice } = await noteFrom({ message: "2 pages", pages: [{ width: 400, height: 600, texts: [{ x: 10, y: 10, text: "One" }] }, { strokes: [{ points: [[1, 1], [2, 2]] }] }] }, "lined");
    expect(notice).toBe("2 pages");
    expect(pagesFor(doc, [0, 1]).map((p) => [p.width, p.height, p.strokes.length, p.texts.length])).toEqual([[400, 600, 0, 1], [794, 1123, 1, 0]]);
    expect(doc.undo.undoStack).toHaveLength(0);
    await expect(noteFrom({ pages: [] }, "blank")).rejects.toThrow("no pages");
    await expect(noteFrom({ pages: [{ images: [{ x: 0, y: 0, w: 5, h: 5, bytes: new Uint8Array(9) }] }] }, "blank")).rejects.toThrow("PNG or JPEG");
    expect(() => fileFrom({})).toThrow("text or bytes");
  });
});

class MapStorage implements PluginStorage {
  rows = new Map<string, unknown>();
  all = async () => [...this.rows.values()];
  put = async (id: string, v: unknown) => void this.rows.set(id, structuredClone(v));
  remove = async (id: string) => void this.rows.delete(id);
}

describe("plugin store", () => {
  const find = (id: string) => examples.find((e) => e.manifest.id === id)!;

  it("adds to the registries while on, and takes it all away again", async () => {
    const storage = new MapStorage();
    const s = new PluginStore(storage);
    await s.install(find("study-pages"));
    await s.install(find("text-files"));
    await s.install(find("graph-tools"));
    expect(template("study-pages/narrow").label).toBe("Narrow ruled");
    expect(palettes().some((p) => p.id === "study-pages/clear")).toBe(true);
    expect(exporters().some((e) => e.id === "text-files/markdown")).toBe(true);
    expect(importerFor("C:\\a\\Notes.md")?.id).toBe("text-files/text");
    expect(s.commands().map((c) => c.command.id)).toEqual(["axes", "smooth"]);

    await s.setOn("study-pages", false);
    expect(template("study-pages/narrow").id).toBe("blank");
    await s.remove("text-files");
    expect(exporters().some((e) => e.id === "text-files/markdown")).toBe(false);
    expect(importerFor("Notes.md")).toBeNull();

    await s.install(makePackage(JSON.stringify(cmd), "1")); // no author or description
    // The next launch finds the same, and a damaged row doesn't stop the rest.
    storage.rows.set("junk", { manifest: { id: 5 } });
    const again = new PluginStore(storage);
    await again.load();
    expect(again.list.map((p) => [p.manifest.id, p.on])).toEqual([["demo", true], ["graph-tools", true], ["study-pages", false]]);
  });

  it("replaces an older version instead of adding a second", async () => {
    const s = new PluginStore(new MapStorage());
    await s.install(makePackage(JSON.stringify(cmd), "1"));
    await s.install(makePackage(JSON.stringify({ ...cmd, version: "2.0.0" }), "2"));
    expect(s.list.map((p) => [p.manifest.version, p.code])).toEqual([["2.0.0", "2"]]);
    expect(s.commands()).toHaveLength(1);
  });
});
