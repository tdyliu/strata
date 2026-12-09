/** Builds the PDF off the main thread: the job is plain data (see preparePdf). */
import { assemblePdf, type PdfJob } from "./pdf";

self.onmessage = async (e: MessageEvent<PdfJob>) => {
  try {
    const bytes = await assemblePdf(e.data);
    (self as unknown as Worker).postMessage({ bytes }, [bytes.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
