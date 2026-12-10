import { describe, expect, it } from "vitest";
import { AssetAssembler, CHUNK, chunks } from "./assets";

async function sha(b: Uint8Array) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

describe("asset chunks", () => {
  it("splits 40 KB into 3 chunks of at most 16 KB and reassembles out of order", async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(40 * 1024));
    const hash = await sha(bytes);
    const parts = chunks(hash, bytes);
    expect(CHUNK).toBe(16 * 1024);
    expect(parts).toHaveLength(3);
    expect(parts.every((p) => p.data.length <= CHUNK)).toBe(true);
    const a = new AssetAssembler();
    expect(await a.add(parts[2])).toBeNull();
    expect(await a.add(parts[0])).toBeNull();
    const done = await a.add(parts[1]);
    expect(done?.hash).toBe(hash);
    expect(done?.bytes).toEqual(bytes);
  });

  it("rejects when the bytes don't match the hash", async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(100));
    const parts = chunks(await sha(bytes), bytes);
    parts[0].data[0] ^= 1;
    await expect(new AssetAssembler().add(parts[0])).rejects.toThrow();
  });

  it("handles an empty asset", async () => {
    const bytes = new Uint8Array(0);
    const parts = chunks(await sha(bytes), bytes);
    expect(parts).toHaveLength(1);
    expect((await new AssetAssembler().add(parts[0]))?.bytes.length).toBe(0);
  });

  it("ignores a chunk claiming an absurd count", async () => {
    const a = new AssetAssembler();
    expect(await a.add({ t: "chunk", hash: "x", i: 0, n: 2 ** 31, data: new Uint8Array(1) })).toBeNull();
  });
});
