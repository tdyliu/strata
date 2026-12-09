/**
 * The one place pdf.js is loaded. The web view uses the modern build with its worker; tests
 * (Node, no DOM) use the legacy build, which runs without a worker.
 */
import type * as PdfJs from "pdfjs-dist";

export type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

let lib: Promise<typeof PdfJs> | null = null;

export function pdfjs(): Promise<typeof PdfJs> {
  lib ??= (async () => {
    if (typeof document === "undefined") {
      return (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as typeof PdfJs;
    }
    const m = await import("pdfjs-dist");
    const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    m.GlobalWorkerOptions.workerSrc = worker.default;
    return m;
  })();
  return lib;
}

/** A wrong or missing password. `wrong` is false the first time a password is needed. */
export class PdfPasswordError extends Error {
  constructor(readonly wrong: boolean) {
    super(wrong ? "Wrong password" : "This PDF needs a password");
  }
}

/** Opens a PDF. pdf.js keeps the buffer, so it gets a copy and the caller's bytes stay usable. */
export async function openPdf(bytes: Uint8Array, password?: string): Promise<PdfJs.PDFDocumentProxy> {
  const { getDocument, PasswordResponses } = await pdfjs();
  const task = getDocument({ data: bytes.slice(), password, enableXfa: false });
  try {
    return await task.promise;
  } catch (e) {
    const err = e as { name?: string; code?: number; message?: string };
    if (err?.name === "PasswordException") throw new PdfPasswordError(err.code === PasswordResponses.INCORRECT_PASSWORD);
    throw new Error(err?.message ?? String(e));
  }
}

/** PDF points to world units (96 per inch). */
export const PT = 96 / 72;
