/**
 * A Strata PDF without Strata's own additions: annotations whose /NM starts with "strata:"
 * and the strata* attachments. What's left is the page as other apps made it, the background
 * a reopened note draws its editable ink over.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";

const text = (o: unknown) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : "");

export async function stripStrata(bytes: Uint8Array): Promise<Uint8Array> {
  const d = await PDFDocument.load(bytes, { updateMetadata: false });
  for (const p of d.getPages()) {
    const annots = p.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const a = d.context.lookup(annots.get(i));
      if (a instanceof PDFDict && text(a.lookup(PDFName.of("NM"))).startsWith("strata:")) annots.remove(i);
    }
  }
  const ours = (spec: unknown) => spec instanceof PDFDict && /^strata/.test(text(spec.lookup(PDFName.of("UF"))) || text(spec.lookup(PDFName.of("F"))));
  const names = d.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const files = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const list = files?.lookupMaybe(PDFName.of("Names"), PDFArray);
  if (list) {
    for (let i = list.size() - 2; i >= 0; i -= 2) if (text(list.lookup(i)).startsWith("strata")) (list.remove(i + 1), list.remove(i));
    if (!list.size()) names!.delete(PDFName.of("EmbeddedFiles"));
    if (!names!.keys().length) d.catalog.delete(PDFName.of("Names"));
  }
  const af = d.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  if (af) {
    for (let i = af.size() - 1; i >= 0; i--) if (ours(af.lookup(i))) af.remove(i);
    if (!af.size()) d.catalog.delete(PDFName.of("AF"));
  }
  return d.save();
}
