import { describe, expect, it } from "vitest";
import { NoteDoc } from "../doc/note";
import { accessOf, readGrants } from "./grants";
import { readInvite } from "./keys";
import type { CollabPrefs } from "./settings";
import { CollabStore, type CollabTab, type StoreDeps } from "./store.svelte";

function tab(o: Partial<CollabTab> = {}): CollabTab {
  return { id: "t1", doc: NoteDoc.create(), docId: "", shareKeys: [], files: new Map(), ...o };
}

function deps(mode: CollabPrefs["mode"]) {
  const started: string[] = [];
  const codes: [string, string][] = [];
  let saves = 0;
  const d: StoreDeps = {
    prefs: () => ({ mode, signaling: "wss://sig/ws", showCursors: true, maxPeople: 12 }),
    save: async () => (saves++, true),
    busy: () => false,
    lan: async () => (mode === "host" ? "ws://192.168.1.5:8787/ws" : null),
    lanStop: () => {},
    start: async (_h, room) => {
      started.push(room);
      return { session: { destroy() {}, peers: () => [], awareness: null } as never, close() {} };
    },
    codes: () => ({ putCode: (c, t) => void codes.push([c, t]), close() {} }),
    replaceDoc: (t) => t.doc,
    name: () => "Me",
    pagesBase: "https://example.test/strata",
  };
  return { d, started, codes, saves: () => saves };
}

const opts = { role: "edit" as const, perms: ["ink", "text"] as ("ink" | "text")[], expires: null, save: false };

describe("CollabStore", () => {
  it("with mode join, share throws and makes no key", async () => {
    const { d, saves } = deps("join");
    const s = new CollabStore(d);
    const t = tab();
    await expect(s.share(t, opts)).rejects.toThrow();
    expect(t.shareKeys).toEqual([]);
    expect(saves()).toBe(0);
  });

  it("with mode host, share makes exactly one key and a link readInvite accepts with the chosen perms", async () => {
    const { d, codes, saves } = deps("host");
    const s = new CollabStore(d);
    const t = tab();
    const out = await s.share(t, opts);
    expect(t.shareKeys).toHaveLength(1);
    expect(t.docId).not.toBe("");
    expect(saves()).toBe(1);
    const token = out.link.split("#")[1];
    expect(out.link.startsWith("https://example.test/strata/join#")).toBe(true);
    expect(out.appLink).toBe(`strata://join#${token}`);
    const inv = await readInvite(token);
    expect(inv?.perms).toEqual(["ink", "text"]);
    expect(inv?.role).toBe("edit");
    expect(inv?.pub).toBe(t.shareKeys[0].pub);
    expect(inv?.lan).toBe("ws://192.168.1.5:8787/ws");
    expect(out.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(codes).toEqual([[out.code, token]]);
    // A second link reuses the key.
    await s.share(t, opts);
    expect(t.shareKeys).toHaveLength(1);
    expect(s.links(t).map((l) => l.role)).toEqual(["edit", "edit"]);
  });

  it("revoke stops a link", async () => {
    const { d } = deps("host");
    const s = new CollabStore(d);
    const t = tab();
    const out = await s.share(t, opts);
    const inv = (await readInvite(out.link.split("#")[1]))!;
    await s.revoke(t, inv.linkId);
    const pubs = t.shareKeys.map((k) => k.pub);
    expect(accessOf({ member: false, invite: inv }, await readGrants(t.doc.ydoc, pubs), Date.now(), pubs).role).toBe("none");
    expect(s.links(t)).toEqual([]);
  });

  it("resetSharing makes old invites fail accessOf", async () => {
    const { d } = deps("host");
    const s = new CollabStore(d);
    const t = tab();
    const out = await s.share(t, opts);
    const inv = (await readInvite(out.link.split("#")[1]))!;
    const old = t.shareKeys[0].pub;
    await s.resetSharing(t);
    expect(t.shareKeys).toHaveLength(1);
    expect(t.shareKeys[0].pub).not.toBe(old);
    expect(s.links(t)).toEqual([]);
    const pubs = t.shareKeys.map((k) => k.pub);
    expect(accessOf({ member: false, invite: inv }, await readGrants(t.doc.ydoc, pubs), Date.now(), pubs).role).toBe("none");
  });

  it("a tab with no share keys starts no session; one with keys joins its room", async () => {
    const { d, started } = deps("host");
    const s = new CollabStore(d);
    await s.open(tab());
    expect(started).toEqual([]);
    const { d: d2 } = deps("host");
    const keyed = tab();
    await new CollabStore(d2).share(keyed, opts);
    await s.open(keyed);
    expect(started).toHaveLength(1);
    expect(s.sessions.has(keyed.id)).toBe(true);
  });

  it("with mode off, a keyed tab starts no session", async () => {
    const { d: host } = deps("host");
    const keyed = tab();
    await new CollabStore(host).share(keyed, opts);
    const { d, started } = deps("off");
    await new CollabStore(d).open(keyed);
    expect(started).toEqual([]);
  });
});
