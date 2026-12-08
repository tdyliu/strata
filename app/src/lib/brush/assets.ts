import { invoke } from "@tauri-apps/api/core";
import { native } from "../doc/io";

/**
 * Tip and grain images, named by the sha-256 of their PNG bytes. One registry for the renderer,
 * the brush library (whose copies live in the app config dir) and notes (which embed theirs).
 */
const mem = new Map<string, Uint8Array>();
const pending = new Map<string, Promise<Uint8Array | null>>();

export async function sha256(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The image if it is already in memory. */
export function assetBytes(sha: string): Uint8Array | undefined {
  return mem.get(sha);
}

/** Registers an image a note carries. */
export function putAsset(sha: string, png: Uint8Array): void {
  mem.set(sha, png);
}

/** The image from memory, else from the device brush library; null if neither has it. */
export function loadAsset(sha: string): Promise<Uint8Array | null> {
  const m = mem.get(sha);
  if (m) return Promise.resolve(m);
  let p = pending.get(sha);
  if (!p) {
    p = (native ? invoke<ArrayBuffer>("brushlib_get_asset", { sha }).then((b) => new Uint8Array(b)) : Promise.resolve(null))
      .then((b) => (b && mem.set(sha, b), b))
      .catch(() => null)
      .finally(() => pending.delete(sha));
    pending.set(sha, p);
  }
  return p;
}

/** Adds a new image to the brush library; returns its name. */
export async function addAsset(png: Uint8Array): Promise<string> {
  const sha = await sha256(png);
  mem.set(sha, png);
  if (native) await invoke("brushlib_put_asset", png, { headers: { sha } });
  return sha;
}
