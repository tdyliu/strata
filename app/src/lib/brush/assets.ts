import { invoke } from "@tauri-apps/api/core";
import { native } from "../doc/io";

/**
 * Tip and grain images, named by the sha-256 of their PNG bytes. One registry for the renderer,
 * the brush library (whose copies live in the app config dir) and notes (which embed theirs).
 */
const mem = new Map<string, Uint8Array>();
const listeners = new Set<(sha: string) => void>();

/** Calls `fn` with each image's name as it arrives; returns an unsubscribe function. */
export function onAsset(fn: (sha: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function remember(sha: string, png: Uint8Array) {
  const known = mem.has(sha);
  mem.set(sha, png);
  if (!known) for (const fn of listeners) fn(sha);
}
const pending = new Map<string, Promise<Uint8Array | null>>();

export async function sha256(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The image if it is already in memory. */
export function assetBytes(sha: string): Uint8Array | undefined {
  return mem.get(sha);
}

/** Same limit as brush packs. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/** Larger images decode to hundreds of MB before they could be scaled down. */
export const MAX_IMAGE_SIDE = 4096;

/** Width and height from a PNG's IHDR, without decoding; null if it isn't a PNG. */
export function pngSize(png: Uint8Array): [number, number] | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  if (png.length < 24 || sig.some((b, i) => png[i] !== b)) return null;
  const v = new DataView(png.buffer, png.byteOffset, 24);
  return [v.getUint32(16), v.getUint32(20)];
}

/** A PNG small enough to decode safely. */
export function imageFits(png: Uint8Array): boolean {
  const s = pngSize(png);
  return !!s && png.length <= MAX_IMAGE_BYTES && s.every((n) => n > 0 && n <= MAX_IMAGE_SIDE);
}

const fromLibrary = (sha: string): Promise<Uint8Array | null> =>
  native ? invoke<ArrayBuffer>("brushlib_get_asset", { sha }).then((b) => new Uint8Array(b)) : Promise.resolve(null);

/**
 * Registers an image a note carries. It is kept only if its bytes hash to `sha` and it fits;
 * otherwise the device library's copy (if any) is used. A known image is never replaced.
 */
export function putAsset(sha: string, png: Uint8Array): Promise<void> {
  const known = pending.get(sha);
  if (mem.has(sha) || known) return (known ?? Promise.resolve()).then(() => {});
  const p = (imageFits(png) ? sha256(png) : Promise.resolve(""))
    .then((h) => (h === sha ? png : fromLibrary(sha)))
    .then((b) => (b && remember(sha, b), b))
    .catch(() => null)
    .finally(() => pending.delete(sha));
  pending.set(sha, p);
  return p.then(() => {});
}

/** The image from memory, else from the device brush library; null if neither has it. */
export function loadAsset(sha: string): Promise<Uint8Array | null> {
  const m = mem.get(sha);
  if (m) return Promise.resolve(m);
  let p = pending.get(sha);
  if (!p) {
    p = fromLibrary(sha)
      .then((b) => (b && remember(sha, b), b))
      .catch(() => null)
      .finally(() => pending.delete(sha));
    pending.set(sha, p);
  }
  return p;
}

/** Adds a new image to the brush library; returns its name. */
export async function addAsset(png: Uint8Array): Promise<string> {
  const sha = await sha256(png);
  remember(sha, png);
  // Name then bytes in one body: Android's IPC doesn't carry headers reliably.
  if (native) {
    const body = new Uint8Array(64 + png.length);
    body.set(new TextEncoder().encode(sha));
    body.set(png, 64);
    await invoke("brushlib_put_asset", body);
  }
  return sha;
}
