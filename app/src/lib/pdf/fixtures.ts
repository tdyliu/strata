/**
 * Test-only PDF builders (Node). Never imported by app code.
 */
import { PDFDocument, PDFHexString, PDFName, PDFNumber, StandardFonts, degrees } from "pdf-lib";

export interface FixtureOpts {
  sizes?: [number, number][];
  rotate?: number[];
  text?: string;
  form?: boolean;
  outline?: boolean;
  metadata?: boolean;
  attachment?: boolean;
  js?: boolean;
}

export async function makePdf(o: FixtureOpts = {}): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  const sizes = o.sizes ?? [[612, 792]];
  sizes.forEach(([w, h], i) => {
    const p = d.addPage([w, h]);
    if (o.rotate?.[i]) p.setRotation(degrees(o.rotate[i]));
    if (o.text) p.drawText(`${o.text} ${i + 1}`, { x: 72, y: h - 96, size: 18, font });
  });
  if (o.form) {
    const f = d.getForm();
    const p = d.getPage(0);
    f.createTextField("name").addToPage(p, { x: 72, y: 500, width: 200, height: 24 });
    f.createCheckBox("agree").addToPage(p, { x: 72, y: 450, width: 16, height: 16 });
    const r = f.createRadioGroup("size");
    r.addOptionToPage("small", p, { x: 72, y: 400, width: 16, height: 16 });
    r.addOptionToPage("large", p, { x: 112, y: 400, width: 16, height: 16 });
    f.createDropdown("color").addOptions(["red", "blue"]);
    f.getDropdown("color").addToPage(p, { x: 72, y: 350, width: 120, height: 24 });
  }
  if (o.metadata) {
    d.setTitle("Secret title");
    d.setAuthor("Secret author");
    d.setSubject("Secret subject");
    d.setKeywords(["secret"]);
  }
  if (o.attachment) await d.attach(new TextEncoder().encode("hidden"), "hidden.txt", { mimeType: "text/plain" });
  if (o.js) d.addJavaScript("hello", "app.alert('hi')");
  if (o.outline) {
    const first = d.context.nextRef();
    const outlines = d.context.register(d.context.obj({ Type: "Outlines", First: first, Last: first, Count: 1 }));
    d.context.assign(first, d.context.obj({ Title: PDFHexString.fromText("Chapter"), Parent: outlines, Dest: [d.getPage(0).ref, "Fit"] }));
    d.catalog.set(PDFName.of("Outlines"), outlines);
  }
  return d.save();
}

// --- Standard security handler, revision 2 (RC4, 40-bit): enough for pdf.js to ask for a password.

const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6,
  0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const pad = (pw: string) => {
  const b = new TextEncoder().encode(pw).slice(0, 32);
  const out = new Uint8Array(32);
  out.set(b);
  out.set(PAD.subarray(0, 32 - b.length), b.length);
  return out;
};

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** A one-page PDF with no streams or strings, protected by `password` (so nothing needs encrypting). */
export async function makeEncryptedPdf(password: string): Promise<Uint8Array> {
  // @ts-expect-error Node built-in; tests only
  const { createHash } = await import("node:crypto");
  const md5 = (...parts: Uint8Array[]) => {
    const h = createHash("md5");
    parts.forEach((p) => h.update(p));
    return new Uint8Array(h.digest());
  };
  const d = await PDFDocument.create({ updateMetadata: false });
  d.addPage([612, 792]).node.delete(PDFName.of("Contents"));
  const id = Uint8Array.from({ length: 16 }, (_, i) => i * 7);
  const P = -4;
  const O = rc4(md5(pad("owner")).subarray(0, 5), pad(password));
  const pBytes = new Uint8Array(4);
  new DataView(pBytes.buffer).setInt32(0, P, true);
  const key = md5(pad(password), O, pBytes, id).subarray(0, 5);
  const U = rc4(key, PAD);
  const enc = d.context.register(
    d.context.obj({ Filter: "Standard", V: 1, R: 2, O: PDFHexString.of(hex(O)), U: PDFHexString.of(hex(U)), P: PDFNumber.of(P) }),
  );
  d.context.trailerInfo.Encrypt = enc;
  d.context.trailerInfo.ID = d.context.obj([PDFHexString.of(hex(id)), PDFHexString.of(hex(id))]);
  return d.save({ useObjectStreams: false });
}

/** A solid-colour PNG (test pictures: no canvas in Node). */
export async function makePng(w: number, h: number, rgb: [number, number, number] = [255, 255, 255]): Promise<Uint8Array> {
  // No @types/node here: a typed dynamic import keeps zlib out of the type check.
  const { deflateSync } = (await import(/* @vite-ignore */ `node:${"zlib"}`)) as { deflateSync(b: Uint8Array): Uint8Array };
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w);
  iv.setUint32(4, h);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (1 + w * 3) + 1 + x * 3);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
}
