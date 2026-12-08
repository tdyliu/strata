import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BASE_LAYER, layerOf, readLayers } from "./layers";

function page(layers?: unknown[]): Y.Map<unknown> {
  const doc = new Y.Doc();
  const p = doc.getMap<unknown>("p");
  if (layers) {
    const arr = new Y.Array<Y.Map<unknown>>();
    arr.push(
      layers.map((l) => {
        const m = new Y.Map<unknown>();
        for (const [k, v] of Object.entries(l as object)) m.set(k, v);
        return m;
      }),
    );
    p.set("layers", arr);
  }
  return p;
}

describe("readLayers", () => {
  it("gives the implicit base layer for a page without layers", () => {
    expect(readLayers(page())).toEqual([BASE_LAYER]);
    expect(readLayers(page([]))).toEqual([BASE_LAYER]);
  });

  it("clamps opacity and drops entries without an id", () => {
    const ls = readLayers(page([{ id: "a", name: "A", opacity: 2 }, { name: "no id" }, { id: "b", opacity: -1, hidden: true }]));
    expect(ls.map((l) => l.id)).toEqual(["a", "b"]);
    expect(ls[0]).toEqual({ id: "a", name: "A", hidden: false, locked: false, opacity: 1 });
    expect(ls[1].opacity).toBe(0);
    expect(ls[1].hidden).toBe(true);
    expect(ls[1].name).toBe("Layer 2");
  });
});

describe("layerOf", () => {
  const ls = [BASE_LAYER, { ...BASE_LAYER, id: "top", name: "Top" }];
  it("falls back to the bottom layer", () => {
    expect(layerOf(undefined, ls)).toBe("base");
    expect(layerOf("gone", ls)).toBe("base");
    expect(layerOf("top", ls)).toBe("top");
  });
});
