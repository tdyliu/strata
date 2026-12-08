import { addAsset } from "./assets";

/** Largest side kept: tips are drawn small, grain tiles repeat. Bounds GPU memory on small devices. */
const MAX = { tip: 256, grain: 512 } as const;

/**
 * Turns a picture into a brush image, once, at import. A tip becomes a white mask whose alpha
 * is the picture's darkness (dark = paint; existing transparency is kept). A grain becomes grey
 * levels in the red channel. Returns the asset's sha-256 name.
 */
export async function importBrushImage(file: Blob, kind: "tip" | "grain"): Promise<string> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, MAX[kind] / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d")!;
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
    if (kind === "tip") {
      d[i + 3] = Math.round((1 - lum) * d[i + 3]);
      d[i] = d[i + 1] = d[i + 2] = 255;
    } else {
      d[i] = d[i + 1] = d[i + 2] = Math.round(lum * 255);
      d[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const png = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
  return addAsset(png);
}
