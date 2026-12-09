import { describe, expect, it } from "vitest";
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { loadSignatures, MAX_SIGNATURES, removeSignature, saveSignature, signatureStrokes } from "./signatures.svelte";

function fakeStore(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 };
}

const line = { def: LEGACY.pen, color: "#22282A", size: 3, pressure: DEFAULT_PRESSURE, points: [0, 0, 0.5, 0, 0, 0, 120, 30, 0.7, 0, 0, 16] };

describe("signatures", () => {
  it("round-trip through storage", () => {
    const store = fakeStore();
    const sig = saveSignature([line], store);
    expect([sig.w, sig.h]).toEqual([120, 30]);
    const [back] = loadSignatures(store);
    expect(back.id).toBe(sig.id);
    const [s] = signatureStrokes(back, [10, 20]);
    expect(s.def).toEqual(LEGACY.pen);
    expect(s.color).toBe("#22282A");
    expect(Array.from(s.points)).toEqual([10, 20, 0.5, 0, 0, 0, 130, 50, expect.closeTo(0.7, 5), 0, 0, 16]);
    removeSignature(sig.id, store);
    expect(loadSignatures(store)).toEqual([]);
  });

  it("keeps at most 8, newest first", () => {
    const store = fakeStore();
    const ids = Array.from({ length: 10 }, () => saveSignature([line], store).id);
    expect(MAX_SIGNATURES).toBe(8);
    expect(loadSignatures(store).map((s) => s.id)).toEqual(ids.reverse().slice(0, 8));
  });

  it("ignores junk in storage", () => {
    const store = fakeStore();
    store.setItem("strata.signatures", "{not json");
    expect(loadSignatures(store)).toEqual([]);
  });
});
