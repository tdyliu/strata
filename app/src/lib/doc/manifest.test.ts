import { describe, expect, it } from "vitest";
import { nextIdentity } from "./manifest";

describe("nextIdentity", () => {
  const base = { docId: "keep", revisions: [{ ms: 1, device: "pc" }], shareKeys: [{ pub: "P", priv: "S" }] };

  it("a plain save keeps the docId", () => {
    expect(nextIdentity(base, { copy: false, snapshot: false, now: 5, device: "pc" })).toEqual(base);
  });

  it("a copy gets a fresh docId", () => {
    const r = nextIdentity(base, { copy: true, snapshot: false, now: 5, device: "pc" });
    expect(r.docId).not.toBe("keep");
    expect(r.docId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("nextIdentity drops share keys on copy", () => {
    expect(nextIdentity(base, { copy: true, snapshot: false, now: 5, device: "pc" }).shareKeys).toEqual([]);
  });

  it("nextIdentity keeps share keys on plain save", () => {
    expect(nextIdentity(base, { copy: false, snapshot: false, now: 5, device: "pc" }).shareKeys).toEqual(base.shareKeys);
  });

  it("an empty docId (older file) gets one", () => {
    expect(nextIdentity({ docId: "", revisions: [], shareKeys: [] }, { copy: false, snapshot: false, now: 5, device: "pc" }).docId).toHaveLength(36);
  });

  it("a snapshot write appends {ms, device} to revisions", () => {
    const r = nextIdentity(base, { copy: false, snapshot: true, now: 9, device: "tablet" });
    expect(r.revisions).toEqual([{ ms: 1, device: "pc" }, { ms: 9, device: "tablet" }]);
    expect(base.revisions).toHaveLength(1); // not mutated
  });
});
