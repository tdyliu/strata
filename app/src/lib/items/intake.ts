/**
 * Bringing pictures into a note: upright (EXIF orientation applied, so pdf-lib and every viewer
 * agree), no larger than the quality cap, stored once under their hash as `assets/<sha>.<ext>`.
 */
import { sha256, pngSize } from "../brush/assets";
import { readBg, assetName } from "../doc/background";
import { itemAssets } from "../doc/items";
import { noteAssets, type NoteDoc } from "../doc/note";
import type * as Y from "yjs";

export interface Intaken {
  bytes: Uint8Array;
  ext: "png" | "jpg";
  /** Natural size, pixels, upright. */
  w: number;
  h: number;
}

export interface IntakeDeps {
  /** Decodes (honouring EXIF orientation) and redraws at w × h. */
  encode(bytes: Uint8Array, w: number, h: number, ext: "png" | "jpg"): Promise<Uint8Array>;
  /** Upright size of an image the header parsers don't know (WebP, GIF…). */
  measure?(bytes: Uint8Array): Promise<[number, number]>;
}

const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8;

/** Walks JPEG segments up to the first frame header. */
function* segments(b: Uint8Array): Generator<{ marker: number; at: number; len: number }> {
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    if (marker === 0xd9 || marker === 0xda) return;
    const len = (b[i + 2] << 8) | b[i + 3];
    yield { marker, at: i + 4, len: len - 2 };
    i += 2 + len;
  }
}

/** The EXIF orientation (1..8) of a JPEG; 1 when absent. */
export function exifOrientation(b: Uint8Array): number {
  if (!isJpeg(b)) return 1;
  for (const s of segments(b)) {
    if (s.marker !== 0xe1 || String.fromCharCode(...b.subarray(s.at, s.at + 4)) !== "Exif") continue;
    const t = s.at + 6;
    const le = b[t] === 0x49;
    const v = new DataView(b.buffer, b.byteOffset);
    const u16 = (o: number) => v.getUint16(t + o, le);
    const u32 = (o: number) => v.getUint32(t + o, le);
    const ifd = u32(4);
    const n = u16(ifd);
    for (let k = 0; k < n; k++) {
      const e = ifd + 2 + k * 12;
      if (u16(e) === 0x0112) {
        const o = u16(e + 8);
        return o >= 1 && o <= 8 ? o : 1;
      }
    }
  }
  return 1;
}

/** Upright pixel size from a PNG or JPEG header; null for other formats. */
export function imageSize(b: Uint8Array): [number, number] | null {
  const png = pngSize(b);
  if (png) return png;
  if (!isJpeg(b)) return null;
  for (const s of segments(b)) {
    if (s.marker >= 0xc0 && s.marker <= 0xcf && s.marker !== 0xc4 && s.marker !== 0xc8 && s.marker !== 0xcc) {
      const h = (b[s.at + 1] << 8) | b[s.at + 2];
      const w = (b[s.at + 3] << 8) | b[s.at + 4];
      return exifOrientation(b) >= 5 ? [h, w] : [w, h];
    }
  }
  return null;
}

export async function intakeImage(bytes: Uint8Array, mime: string, maxSide: number, deps: IntakeDeps = browserIntake): Promise<Intaken> {
  const ext: "png" | "jpg" = mime === "image/jpeg" || isJpeg(bytes) ? "jpg" : "png";
  const known = imageSize(bytes);
  const [w, h] = known ?? (await (deps.measure ?? browserIntake.measure!)(bytes));
  const k = Math.min(1, maxSide / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * k));
  const th = Math.max(1, Math.round(h * k));
  const turned = ext === "jpg" && exifOrientation(bytes) !== 1;
  if (known && k === 1 && !turned) return { bytes, ext, w, h };
  return { bytes: await deps.encode(bytes, tw, th, ext), ext, w: tw, h: th };
}

export const browserIntake: IntakeDeps = {
  async encode(bytes, w, h, ext) {
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: "from-image" });
    const c = new OffscreenCanvas(w, h);
    c.getContext("2d")!.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const blob = await c.convertToBlob(ext === "jpg" ? { type: "image/jpeg", quality: 0.9 } : { type: "image/png" });
    return new Uint8Array(await blob.arrayBuffer());
  },
  async measure(bytes) {
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: "from-image" });
    const s: [number, number] = [bmp.width, bmp.height];
    bmp.close();
    return s;
  },
};

/** Share of the page (or visible area) a new picture may cover at most. */
export const FIT = 0.6;

/**
 * Stores the picture and adds it as an object on `page`, centred on `at` (page-local; default the
 * area's centre), scaled down to fit within 60% of `page` (the page size, or the visible area on an
 * infinite canvas) and never above its natural size. Returns the new object's id.
 */
export async function placeImage(
  doc: NoteDoc,
  files: Map<string, Uint8Array>,
  page: number,
  img: Intaken,
  opts: { page: [number, number]; at?: [number, number]; layer?: string },
): Promise<string> {
  const sha = await sha256(img.bytes);
  files.set(`assets/${sha}.${img.ext}`, img.bytes);
  const [W, H] = opts.page;
  const k = Math.min(1, (FIT * W) / img.w, (FIT * H) / img.h);
  const [x, y] = opts.at ?? [W / 2, H / 2];
  return doc.addItem(page, { kind: "image", asset: sha, ext: img.ext, x, y, w: img.w * k, h: img.h * k, rot: 0, opacity: 1, ...(opts.layer ? { layer: opts.layer } : {}) });
}

/** Every `assets/…` entry the note still uses: object pictures, page backgrounds and brush images. */
export function referencedAssets(doc: NoteDoc): Set<string> {
  const out = new Set<string>();
  for (const p of doc.pages.toArray()) {
    const bg = readBg(p);
    if (bg) out.add(assetName(bg));
    for (const m of (p.get("items") as Y.Array<Y.Map<unknown>> | undefined)?.toArray() ?? []) for (const n of itemAssets(m)) out.add(n);
  }
  for (const sha of noteAssets(doc.ydoc)) out.add(`assets/${sha}.png`);
  return out;
}
