/** Asset transfer between peers: 16 KB chunks, checked against their sha-256 before use. */
import type { Msg } from "./wire";

export const CHUNK = 16 * 1024;
/** 512 MB: larger than any picture or PDF a note holds; a peer claiming more is ignored. */
const MAX_CHUNKS = 32 * 1024;
type Chunk = Extract<Msg, { t: "chunk" }>;

export function chunks(hash: string, bytes: Uint8Array): Chunk[] {
  const n = Math.max(1, Math.ceil(bytes.length / CHUNK));
  return Array.from({ length: n }, (_, i) => ({ t: "chunk", hash, i, n, data: bytes.slice(i * CHUNK, (i + 1) * CHUNK) }));
}

async function sha256Hex(b: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export class AssetAssembler {
  private parts = new Map<string, (Uint8Array | undefined)[]>();

  /** Adds a chunk; resolves the whole asset once complete, null before. Rejects if the bytes don't match the hash. */
  async add(c: Chunk): Promise<{ hash: string; bytes: Uint8Array } | null> {
    if (c.n < 1 || c.n > MAX_CHUNKS || c.i >= c.n) return null;
    let p = this.parts.get(c.hash);
    if (!p || p.length !== c.n) this.parts.set(c.hash, (p = Array.from({ length: c.n }, () => undefined)));
    p[c.i] = c.data;
    if (p.some((x) => !x)) return null;
    this.parts.delete(c.hash);
    const bytes = new Uint8Array(p.reduce((n, x) => n + x!.length, 0));
    let o = 0;
    for (const x of p) {
      bytes.set(x!, o);
      o += x!.length;
    }
    if ((await sha256Hex(bytes)) !== c.hash) throw new Error(`asset ${c.hash.slice(0, 8)} failed its hash check`);
    return { hash: c.hash, bytes };
  }
}
