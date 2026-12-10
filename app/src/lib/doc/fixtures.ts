/**
 * Test fixture shared by export tests (Review Focus 1): a 612×792 page turned 90°, with an image
 * (rotated 30°, cropped) and ink on layer 1, a text box and ink on layer 2, and an open sticky.
 */
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import type { TextStyle } from "./items";
import { NoteDoc } from "./note";

/** A 1×1 opaque red PNG. */
export const RED_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);
export const RED_SHA = "f".repeat(64);
export const FIXTURE_STYLE: TextStyle = { font: "sans", size: 18, color: "#1A1A1A", align: "left", bold: false, italic: false };

export function objectsFixture(): { doc: NoteDoc; files: Map<string, Uint8Array>; layers: [string, string] } {
  const doc = NoteDoc.create();
  doc.setPageBg([0], { kind: "image", asset: "e".repeat(64) }, [612, 792]);
  doc.setPageBg([0], null);
  const l1 = doc.layers(0)[0].id;
  const l2 = doc.addLayer(0);
  const files = new Map<string, Uint8Array>([[`assets/${RED_SHA}.png`, RED_PNG]]);
  doc.addItem(0, { kind: "image", asset: RED_SHA, ext: "png", crop: [0, 0, 1, 1], x: 150, y: 200, w: 40, h: 30, rot: 30, opacity: 1, layer: l1 });
  doc.addItem(0, { kind: "text", text: "Hello", style: FIXTURE_STYLE, x: 300, y: 300, w: 120, h: 24, rot: 0, opacity: 1, layer: l2 });
  doc.addItem(0, { kind: "sticky", text: "Note", color: "#FFE58A", open: true, style: FIXTURE_STYLE, x: 500, y: 600, w: 200, h: 200, rot: 0, opacity: 1 });
  const line = (y: number) => buildStroke({ id: "", brush: "", def: LEGACY.pen, color: "#2450A8", size: 4, pressure: DEFAULT_PRESSURE, points: [100, y, 0.5, 0, 0, 0, 400, y, 0.5, 0, 0, 50] });
  const [a] = doc.addStrokes(0, [line(200)]);
  const [b] = doc.addStrokes(0, [line(300)]);
  doc.moveToLayer(0, [a], l1);
  doc.moveToLayer(0, [b], l2);
  doc.rotatePages([0], 1);
  return { doc, files, layers: [l1, l2] };
}
