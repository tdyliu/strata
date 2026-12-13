import { describe, expect, it, vi } from "vitest";
import type { ShareKey } from "../doc/manifest";
import { NoteDoc } from "../doc/note";
import { accessOf, readGrants } from "./grants";
import { readInvite } from "./keys";
import type { CollabPrefs } from "./settings";
import { CollabStore, Presence, type CollabTab, type StoreDeps } from "./store.svelte";

function tab(o: Partial<CollabTab> = {}): CollabTab {
  return { id: "t1", doc: NoteDoc.create(), docId: "", shareKeys: [], files: new Map(), ...o };
}

function deps(mode: CollabPrefs["mode"], own = { on: true }) {
  const started: string[] = [];
  const codes: [string, string][] = [];
  let saves = 0;
  const vault = new Map<string, ShareKey[]>();
  const d: StoreDeps = {
    prefs: () => ({ mode, signaling: "wss://sig/ws", showCursors: true, ownDevices: own.on, maxPeople: 12 }),
    save: async () => (saves++, true),
    keys: async (id) => vault.get(id) ?? [],
    addKeys: async (id, keys) => (vault.set(id, [...(vault.get(id) ?? []), ...keys]), vault.get(id)!),
    auto: (t) => t.id === "synced",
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
  return { d, started, codes, vault, saves: () => saves };
}

const opts = { role: "edit" as const, perms: ["ink", "text"] as ("ink" | "text")[], expires: null, save: false };

describe("CollabStore", () => {
  it("a synced note goes live by itself with one new key, and a note that doesn't sync stays alone", async () => {
    const { d, started, saves, vault } = deps("host");
    const s = new CollabStore(d);
    const t = tab({ id: "synced", docId: "d1" });
    await Promise.all([s.open(t), s.open(t)]);
    expect([t.shareKeys.length, saves(), started.length]).toEqual([1, 0, 1]); // the note isn't written: its key lives elsewhere
    await s.open(tab({ id: "other", docId: "d2" }));
    expect(started).toHaveLength(1);
    await s.learn([t]); // nothing new
    expect(started).toHaveLength(1);
    vault.set("d1", [...vault.get("d1")!, { pub: "other device", priv: "" }]);
    await s.learn([t]); // another device's key arrived, and nobody is here yet
    expect([started.length, t.shareKeys.length]).toEqual([2, 2]);
    s.close(t);
    expect(s.sessions.size).toBe(0);
  });

  it("live editing between devices off: a synced note leaves, a shared one stays, and on again it returns", async () => {
    const own = { on: true };
    const { d, started } = deps("host", own);
    const s = new CollabStore(d);
    const synced = tab({ id: "synced", docId: "d1" });
    const shared = tab({ id: "shared", docId: "d2" });
    await s.open(synced);
    await s.share(shared, opts);
    own.on = false;
    s.apply([synced, shared]);
    expect([...s.sessions.keys()]).toEqual(["shared"]);
    await s.open(synced);
    expect(started).toHaveLength(2);
    own.on = true;
    s.apply([synced, shared]);
    await s.open(synced);
    expect([...s.sessions.keys()].sort()).toEqual(["shared", "synced"]);
  });

  it("join only: a synced note gets no key", async () => {
    const { d, started, saves } = deps("join");
    await new CollabStore(d).open(tab({ id: "synced", docId: "d1" }));
    expect([saves(), started.length]).toEqual([0, 0]);
  });

  it("a note closed while it joins doesn't stay live", async () => {
    const { d } = deps("host");
    const s = new CollabStore(d);
    const t = tab({ id: "synced", docId: "d1" });
    const p = s.open(t);
    s.close(t);
    await p;
    await Promise.resolve();
    expect(s.sessions.size).toBe(0);
  });

  it("cursors show even when the other device's clock is wrong, and fade by this one's", () => {
    vi.useFakeTimers();
    const doc = NoteDoc.create();
    const states = new Map<number, unknown>([[7, { name: "Tab", color: "#000", live: { x: 1, y: 2, page: 0, at: Date.now() - 3_600_000 } }]]);
    const aw = { clientID: doc.ydoc.clientID, on() {}, off() {}, setLocalState() {}, getStates: () => states };
    const p = new Presence(() => aw as never, () => ({ name: "Me", color: "#111" }), () => true);
    expect(p.cursors()).toHaveLength(1);
    vi.advanceTimersByTime(6000);
    expect(p.cursors()).toHaveLength(0);
    p.stop();
    vi.useRealTimers();
  });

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

  it("a shared note joins its room only where its key is known", async () => {
    const { d, started, vault } = deps("host");
    const s = new CollabStore(d);
    const t = tab({ docId: "d1" });
    await s.share(t, opts);
    s.close(t);
    const key = vault.get("d1")!;
    vault.clear(); // someone handed the file
    await s.open(t);
    expect(started).toHaveLength(1);
    vault.set("d1", key); // the same person's other device
    await s.open(t);
    expect(started).toHaveLength(2);
    await s.open(t);
    expect(started).toHaveLength(2);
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
