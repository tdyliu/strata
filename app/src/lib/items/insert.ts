/** Putting pictures on the page from the file picker, the clipboard or a drop. */
import { imageQuality } from "../brush/quality";
import type { InkEngine } from "../ink/engine";
import { MAX_PX } from "../pdf/bg";
import { intakeImage, placeImage } from "./intake";

/** Adds each picture as an object; a drop point (canvas px) places them there, else at the view centre. Returns the new ids. */
export async function insertImages(engine: InkEngine, files: Map<string, Uint8Array>, blobs: Blob[], screen?: [number, number]): Promise<string[]> {
  const ids: string[] = [];
  const where = engine.placement(...(screen ?? []));
  for (const [k, blob] of blobs.entries()) {
    if (!blob.type.startsWith("image/")) continue;
    const img = await intakeImage(new Uint8Array(await blob.arrayBuffer()), blob.type, MAX_PX[imageQuality()]);
    // Several at once fan out a little so none hides another.
    const at = where.at && ([where.at[0] + k * 24, where.at[1] + k * 24] as [number, number]);
    ids.push(await placeImage(engine.doc, files, where.page, img, { page: where.area, at, layer: where.layer }));
  }
  return ids;
}

/** Images on the clipboard (a paste event's items). */
export function clipboardImages(data: DataTransfer | null): File[] {
  return [...(data?.items ?? [])].filter((i) => i.kind === "file" && i.type.startsWith("image/")).map((i) => i.getAsFile()!).filter(Boolean);
}
