import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteDoc } from "./note";
import { DEFAULT_SETUP } from "./paper";
import { drawPage, pageThumb } from "./thumbs";
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import { RED_SHA } from "./fixtures";

describe("pageThumb", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("is drawn again when something on the page changes, and only then", async () => {
    let drawn = 0;
    const ctx = new Proxy({} as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : () => {}), set: (t, k, v) => ((t[k as string] = v), true) });
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext = () => ctx;
        convertToBlob = async () => (drawn++, new Blob([new Uint8Array([drawn])]));
      },
    );
    const d = NoteDoc.create();
    d.addStrokes(0, [buildStroke({ id: "x", brush: "", def: LEGACY.pen, color: "#111111", size: 4, pressure: DEFAULT_PRESSURE, points: [0, 0, 0.5, 0, 0, 0, 10, 10, 0.5, 0, 0, 8] })]);
    const thumb = () => pageThumb(d.pages.get(0), DEFAULT_SETUP);
    await thumb();
    await thumb();
    expect(drawn).toBe(1);
    d.strokes(0).get(0).set("color", "#ff0000"); // the same ink, recoloured
    await thumb();
    expect(drawn).toBe(2);
  });
  it("doesn't throw for a page deleted while thumbnails were being made", async () => {
    const doc = NoteDoc.create();
    doc.addPage(1);
    const gone = doc.pages.get(1);
    doc.deletePages([1]);
    await expect(pageThumb(gone, DEFAULT_SETUP)).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe("drawPage", () => {
  it("thumbnail drawing includes an image item", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, { kind: "image", asset: RED_SHA, ext: "png", x: 100, y: 100, w: 40, h: 30, rot: 0, opacity: 1 });
    const calls: unknown[][] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (t, k) => (k in t ? t[k as string] : k === "drawImage" ? (...a: unknown[]) => calls.push(a) : () => {}),
      set: (t, k, v) => ((t[k as string] = v), true),
    });
    const src = { tag: "item picture" } as unknown as CanvasImageSource;
    drawPage(ctx as never, d.pages.get(0), DEFAULT_SETUP, 1, null, new Map([[id, src]]));
    expect(calls.some((a) => a[0] === src && a[3] === 40 && a[4] === 30)).toBe(true);
  });
});
