/**
 * Minimal zip reading and writing for the web app (the native apps use the Rust `zip` crate).
 * Stored and deflate entries only, no zip64: notes stay far below 4 GB. Compression is the
 * browser's own `CompressionStream("deflate-raw")`.
 */

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function through(b: Uint8Array, s: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([b as BlobPart]).stream().pipeThrough(s);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
export const deflate = (b: Uint8Array) => through(b, new CompressionStream("deflate-raw"));
export const inflate = (b: Uint8Array) => through(b, new DecompressionStream("deflate-raw"));

/** `[name, bytes, stored]`, written in order. */
export type ZipInput = [string, Uint8Array, boolean][];

// 1980-01-01 00:00, as the zip crate writes by default.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

export async function writeZip(entries: ZipInput): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, raw, stored] of entries) {
    const n = enc.encode(name);
    const data = stored ? raw : await deflate(raw);
    const crc = crc32(raw);
    const method = stored ? 0 : 8;
    const local = new Uint8Array(30 + n.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true); // version needed
    l.setUint16(6, 0x0800, true); // UTF-8 names
    l.setUint16(8, method, true);
    l.setUint16(10, DOS_TIME, true);
    l.setUint16(12, DOS_DATE, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, data.length, true);
    l.setUint32(22, raw.length, true);
    l.setUint16(26, n.length, true);
    local.set(n, 30);
    const central = new Uint8Array(46 + n.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true); // made by
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, method, true);
    c.setUint16(12, DOS_TIME, true);
    c.setUint16(14, DOS_DATE, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, raw.length, true);
    c.setUint16(28, n.length, true);
    c.setUint32(42, offset, true);
    central.set(n, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, cdSize, true);
  e.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let at = 0;
  for (const p of [...locals, ...centrals, end]) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export interface ZipEntry {
  name: string;
  /** Raw bytes as stored in the file (still deflated when `deflated`). */
  raw: Uint8Array;
  deflated: boolean;
  dir: boolean;
}

/** Lists a zip's entries from its central directory. Throws on anything that isn't a readable zip. */
export function readZip(b: Uint8Array): ZipEntry[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("damaged file: not a zip");
  const count = v.getUint16(eocd + 10, true);
  let at = v.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > b.length || v.getUint32(at, true) !== 0x02014b50) throw new Error("damaged file: bad directory");
    const method = v.getUint16(at + 10, true);
    const size = v.getUint32(at + 20, true);
    const nlen = v.getUint16(at + 28, true);
    const xlen = v.getUint16(at + 30, true);
    const clen = v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    const name = dec.decode(b.subarray(at + 46, at + 46 + nlen));
    if (method !== 0 && method !== 8) throw new Error(`damaged file: unsupported compression in ${name}`);
    if (local + 30 > b.length || v.getUint32(local, true) !== 0x04034b50) throw new Error("damaged file: bad entry");
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    if (start + size > b.length) throw new Error("damaged file: truncated");
    out.push({ name, raw: b.subarray(start, start + size), deflated: method === 8, dir: name.endsWith("/") });
    at += 46 + nlen + xlen + clen;
  }
  return out;
}

/** An entry's contents, inflated if needed. */
export const entryBytes = (e: ZipEntry) => (e.deflated ? inflate(e.raw) : Promise.resolve(e.raw));
