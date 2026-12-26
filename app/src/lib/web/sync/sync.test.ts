// The web app's sync against a stand-in OneDrive: the cases of crates/strata-sync/tests/engine.rs and
// the tables of plan.rs, state.rs and merge.rs.
// @ts-expect-error Node built-in; tests only
import { readFileSync } from "node:fs";
// @ts-expect-error Node built-in; tests only
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { ShareKey } from "../../doc/manifest";
import { MemFs } from "../fs";
import { readStrata, writeStrata } from "../strata";
import { failed, plan, SyncState, type Action, type Seen } from "./core";
import { SyncEngine, unionKeys, type ShareKeys, type SyncEvent } from "./engine";
import { FakeGraph } from "./fake-graph";
import { mergeNotes, missingUpdate } from "./merge";
import { finishSignIn, OneDrive, startSignIn } from "./onedrive";

declare const __dirname: string;
const fixture = (n: string) => new Uint8Array(readFileSync(resolve(__dirname, "../../../../../crates/strata-sync/tests/fixtures", n)));
const NOW = Date.UTC(2026, 11, 9, 14, 32, 5);
const text = (s: string) => new TextEncoder().encode(s);
const note = (doc: Uint8Array, docId: string, modified: number, title = "T", revisions: { ms: number; device: string }[] = []) =>
  writeStrata({ manifest: { formatVersion: 5, appVersion: "t", title, pages: [], thumbnails: {}, modified, docId, revisions }, doc, files: new Map() });
const vector = (update: Uint8Array) => Y.encodeStateVectorFromUpdate(update);

/** Same strokes and deletions, however the update is laid out. */
function sameInk(a: Uint8Array, b: Uint8Array) {
  const [x, y] = [a, b].map((u) => {
    const d = new Y.Doc({ gc: false });
    Y.applyUpdate(d, u);
    return Y.snapshot(d);
  });
  return Y.equalSnapshots(x, y);
}
const BOTH = "merged-by-rust.yjs";

class Dev {
  fs = new MemFs();
  state = new SyncState();
  saved = "";
  keys: ShareKeys = {};
  now = NOW;
  elsewhere = new Set<string>();
  engine: SyncEngine;
  constructor(
    readonly g: FakeGraph,
    readonly device: string,
  ) {
    this.engine = this.start();
    this.state.setFolder("", true);
  }
  start() {
    // Devices have their own sign-ins; the stand-in keeps one, so each request carries its newest token.
    const f = (async (u: string, i: RequestInit) => {
      if (u.includes("login.")) i = { ...i, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.g.refresh }) };
      else if (new Headers(i.headers).has("authorization")) i = { ...i, headers: { ...(i.headers as Record<string, string>), Authorization: `Bearer ${this.g.access}` } };
      return this.g.fetch(u, i);
    }) as typeof fetch;
    return (this.engine = new SyncEngine({
      fs: this.fs,
      root: "/Strata",
      provider: new OneDrive("app", this.g.refresh, () => {}, f),
      state: this.state,
      saveState: async (s) => void (this.saved = JSON.stringify(s)),
      keys: { load: async () => this.keys, add: async (m) => (this.keys = unionKeys(this.keys, m)) },
      device: this.device,
      trashLocal: (p) => this.fs.move(p, `/Strata/.trash/${p.split("/").pop()}`),
      elsewhere: async (r) => this.elsewhere.has(r),
      now: () => this.now,
    }));
  }
  write = (rel: string, b: Uint8Array) => this.fs.write(`/Strata/${rel}`, b);
  read = (rel: string) => this.fs.read(`/Strata/${rel}`);
  has = async (rel: string) => (await this.fs.kind(`/Strata/${rel}`)) !== null;
  ink = async (rel: string) => (await readStrata(await this.read(rel))).doc;
  id = async (rel: string) => (await readStrata(await this.read(rel))).manifest.docId;
  names = async () => (await this.fs.list("/Strata")).filter((e) => !e.dir && !e.name.startsWith(".")).map((e) => e.name).sort();
  async sweep() {
    const ev: SyncEvent[] = [];
    await this.engine.sweep((e) => ev.push(e));
    return ev;
  }
  async check() {
    const ev: SyncEvent[] = [];
    await this.engine.checkOpen((e) => ev.push(e));
    return ev;
  }
  async rename(from: string, to: string, title: string) {
    const d = await readStrata(await this.read(from));
    d.manifest.title = title;
    await this.fs.move(`/Strata/${from}`, `/Strata/${to}`);
    await this.write(to, await writeStrata(d));
    await this.engine.edit((s) => s.moved(from, to));
  }
}
const pair = () => {
  const g = new FakeGraph();
  return { g, a: new Dev(g, "pc"), b: new Dev(g, "tablet") };
};
/** Both devices hold n.strata with the base ink. */
async function shared() {
  const p = pair();
  await p.a.write("n.strata", await note(fixture("base.yjs"), "id1", 1));
  await p.a.sweep();
  await p.b.sweep();
  return p;
}

describe("plan", () => {
  const base = { etag: "e", hash: "h" };
  const row = (s: Partial<Seen>, want: Action) => expect([s, plan({ note: true, local: null, remote: null, open: false, ...s })]).toEqual([s, want]);
  it("decides as plan.rs does", () => {
    row({}, "nothing");
    row({ local: "h" }, "upload");
    row({ remote: "e" }, "download");
    row({ local: "h", remote: "e" }, "merge");
    row({ local: "h", remote: "e", note: false }, "conflictCopy");
    row({ base, local: "h", remote: "e" }, "nothing");
    row({ base, local: "h2", remote: "e" }, "upload");
    row({ base, local: "h", remote: "e2" }, "merge");
    row({ base, local: "h", remote: "e2", open: true }, "mergeOpen");
    row({ base, local: "h", remote: "e2", note: false }, "download");
    row({ base, local: "h2", remote: "e2" }, "merge");
    row({ base, local: "h2", remote: "e2", note: false }, "conflictCopy");
    row({ base, remote: "e" }, "trashRemote");
    row({ base, remote: "e2" }, "resurrect");
    row({ base, local: "h" }, "trashLocal");
    row({ base, local: "h", open: true }, "upload");
    row({ base, local: "h2" }, "upload");
    row({ base }, "forget");
  });
});

describe("state", () => {
  it("survives a round trip and forgets files for another account", () => {
    const s = new SyncState();
    s.setFolder("Work", true);
    s.useAccount("one");
    s.files.set("a.strata", { etag: "1", hash: "2" });
    s.enqueue({ op: "upload", path: "a.strata" });
    const t = SyncState.parse(JSON.stringify(s));
    expect(t).toEqual(s);
    t.useAccount("two");
    expect([t.files.size, t.queue.length, t.isSynced("Work/x.strata")]).toEqual([0, 0, true]);
  });
  it("follows a folder rename and queues the server's", () => {
    const s = new SyncState();
    s.setFolder("Work", true);
    s.setNote("Work/off.strata", false);
    s.files.set("Work/a.strata", { etag: "1", hash: "2" });
    s.moved("Work", "Job");
    expect([...s.folders, ...s.off]).toEqual(["Job", "Job/off.strata"]);
    expect(s.queue).toEqual([{ op: "move", from: "Work/a.strata", to: "Job/a.strata" }]);
    s.moved("Job", "Work"); // renamed back before syncing
    expect(s.queue.filter((q) => q.op === "move" && q.from === q.to)).toEqual([]);
  });
});

describe("merge", () => {
  it("matches the native merge, and records a revision", async () => {
    const a = await readStrata(await note(fixture("a.yjs"), "id", 5, "Old"));
    const b = await readStrata(await note(fixture("b.yjs"), "id", 9, "New", [{ ms: 3, device: "tablet" }]));
    const m = mergeNotes(a, b, NOW);
    expect([m.localChanged, m.remoteChanged, m.note.manifest.title]).toEqual([true, true, "New"]);
    expect(sameInk(m.note.doc, fixture(BOTH))).toBe(true);
    expect(m.note.manifest.revisions).toEqual([{ ms: 3, device: "tablet" }, { ms: NOW, device: "tablet" }]);
    expect(m.note.files.has(`snapshots/${NOW}.ysnap`)).toBe(true);
    const tab = new Y.Doc({ gc: false });
    Y.applyUpdate(tab, a.doc);
    Y.applyUpdate(tab, missingUpdate(Y.encodeStateVector(tab), m.note));
    expect(sameInk(Y.encodeStateAsUpdate(tab), fixture(BOTH))).toBe(true);
  });
  it("sees a deletion alone as a change, and refuses another note", async () => {
    const d = new Y.Doc({ gc: false });
    d.getArray("x").push([1, 2]);
    const before = Y.encodeStateAsUpdate(d);
    d.getArray("x").delete(0);
    const f = async (u: Uint8Array) => readStrata(await note(u, "i", 1));
    const m = mergeNotes(await f(before), await f(Y.encodeStateAsUpdate(d)), NOW);
    expect([m.localChanged, m.remoteChanged]).toEqual([true, false]);
    expect(() => mergeNotes(m.note, { ...m.note, manifest: { ...m.note.manifest, docId: "j" } }, NOW)).toThrow("different notes");
  });
});

describe("OneDrive", () => {
  const drive = (g: FakeGraph, save = (_: string) => {}) => new OneDrive("app", g.refresh, save, g.fetch);
  it("signs in with PKCE and refuses a reply to another sign-in", async () => {
    const g = new FakeGraph();
    const { url, signIn } = await startSignIn("app", "https://x.test/");
    const q = new URL(url).searchParams;
    g.challenge = q.get("code_challenge")!;
    await expect(finishSignIn("app", signIn, new URLSearchParams({ state: "no", code: "code-1" }), g.fetch)).rejects.toThrow("another sign-in");
    const refresh = await finishSignIn("app", signIn, new URLSearchParams({ state: q.get("state")!, code: "code-1" }), g.fetch);
    expect(refresh).toBe(g.refresh);
    expect(await drive(g).account()).toBe("Test Person");
  });
  it("lists every page, uploads in pieces and guards overwrites", async () => {
    const g = new FakeGraph();
    g.pageSize = 2;
    const d = drive(g);
    const names = ["a", "b", "c", "d", "e"].map((n) => `F #1/${n}.pdf`);
    for (const n of names) await d.put(n, text(n), null);
    expect((await d.list("F #1")).map((e) => e.path)).toEqual(names);
    const big = new Uint8Array(32 * 320 * 1024 * 2 + 7).fill(3);
    const etag = await d.put("big.pdf", big, null);
    expect(g.read("big.pdf")!.every((x) => x === 3) && g.read("big.pdf")!.length === big.length).toBe(true);
    await expect(d.put("big.pdf", text("x"), null)).rejects.toMatchObject({ kind: "precondition" });
    await expect(d.put("big.pdf", text("x"), { ifMatch: "old" })).rejects.toMatchObject({ kind: "precondition" });
    await d.put("big.pdf", new Uint8Array(), { ifMatch: etag });
    expect((await d.get("big.pdf")).bytes.length).toBe(0);
    await expect(d.get("none")).rejects.toMatchObject({ kind: "notFound" });
    await expect(d.rename("big.pdf", "F #1/a.pdf")).rejects.toMatchObject({ kind: "precondition" });
  });
  it("renews the token once, keeps the new one, and says when the sign-in ended", async () => {
    const g = new FakeGraph();
    const saved: string[] = [];
    const d = drive(g, (r) => saved.push(r));
    await Promise.all([d.list(""), d.stat("x"), d.account()]);
    expect(saved).toEqual([g.refresh]);
    g.access = "replaced"; // expired early: a 401, then a fresh token
    await d.list("");
    expect(saved.length).toBe(2);
    g.access = "replaced";
    g.refresh = "gone";
    await expect(d.list("")).rejects.toMatchObject({ kind: "auth" });
    g.before = () => Promise.reject(new TypeError("Failed to fetch"));
    await expect(d.list("")).rejects.toMatchObject({ kind: "offline" });
  });
});

describe("engine", () => {
  it("two devices converge on note edits, then rest", async () => {
    const { a, b, g } = await shared();
    await a.write("n.strata", await note(fixture("a.yjs"), "id1", 10));
    await b.write("n.strata", await note(fixture("b.yjs"), "id1", 20));
    for (const d of [a, b, a]) await d.sweep();
    for (const x of [await a.ink("n.strata"), await b.ink("n.strata")]) expect(sameInk(x, fixture(BOTH))).toBe(true);
    g.log = [];
    for (const d of [a, b]) expect(await d.sweep()).toEqual([]);
    expect(g.log.filter((l) => /^(PUT|PATCH|DELETE|POST)/.test(l))).toEqual([]);
  });

  it("files in unsynced folders and skipped names stay local", async () => {
    const { a, g } = pair();
    await a.write("Work/x.strata", await note(fixture("base.yjs"), "id1", 1));
    for (const n of ["y.strata-tmp", ".trash/z.strata", ".strata-folder.json"]) await a.write(n, text("{}"));
    await a.sweep();
    expect(g.files()).toEqual([".strata-folder.json"]);
    await a.engine.edit((s) => s.setFolder("Work", true));
    await a.sweep();
    expect(g.files()).toContain("Work/x.strata");
  });

  it("a folder turned on elsewhere arrives, unless turned off here", async () => {
    const { a, b, g } = pair();
    await a.write("Work/x.strata", await note(fixture("base.yjs"), "id1", 1));
    await a.engine.edit((s) => s.setFolder("Work", true));
    await a.sweep();
    expect(await b.sweep()).toContainEqual({ kind: "scope" });
    expect(await b.has("Work/x.strata")).toBe(true);
    const c = new Dev(g, "third");
    await c.engine.edit((s) => s.setFolder("Work", false));
    await c.sweep();
    expect(await c.has("Work/x.strata")).toBe(false);
  });

  it("a PDF changed on both sides makes a conflict copy", async () => {
    const { a, b, g } = pair();
    await a.write("x.pdf", text("v1"));
    await a.sweep();
    await b.sweep();
    await a.write("x.pdf", text("from pc"));
    await b.write("x.pdf", text("from tablet"));
    await a.sweep();
    const copy = "x (conflict tablet 2026-12-09 14-32).pdf";
    expect(await b.sweep()).toContainEqual({ kind: "conflict", path: "x.pdf", copy });
    expect([await b.read("x.pdf"), await b.read(copy), g.read(copy)]).toEqual([text("from pc"), text("from tablet"), text("from tablet")]);
    await a.sweep();
    expect(await a.has(copy)).toBe(true);
  });

  it("identical files on a first sync just link up", async () => {
    const { a, b } = pair();
    await a.write("x.pdf", text("same"));
    await b.write("x.pdf", text("same"));
    await a.sweep();
    expect((await b.sweep()).some((e) => e.kind === "conflict")).toBe(false);
    expect(await b.names()).toEqual(["x.pdf"]);
  });

  it("an open note gets the ink, not a file write, and its save keeps both", async () => {
    const { a, b } = await shared();
    const before = await b.read("n.strata");
    b.engine.open.set("n.strata", vector(fixture("base.yjs")));
    await a.write("n.strata", await note(fixture("a.yjs"), "id1", 10));
    await a.sweep();
    expect((await b.check()).find((e) => e.kind === "remote")).toMatchObject({ path: "n.strata", device: "unknown" });
    expect(await b.read("n.strata")).toEqual(before);
    expect((await b.check()).some((e) => e.kind === "remote")).toBe(false);
    await b.write("n.strata", await note(fixture(BOTH), "id1", 30));
    await b.sweep();
    await a.sweep();
    expect(sameInk(await a.ink("n.strata"), fixture(BOTH))).toBe(true);
  });

  it("a note opened while its new version was being written gets the ink it missed", async () => {
    const { a, b } = await shared();
    await a.write("n.strata", await note(fixture("a.yjs"), "id1", 10));
    await a.sweep();
    await b.sweep();
    const ev: SyncEvent[] = [];
    await b.engine.opened("n.strata", vector(fixture("base.yjs")), (e) => ev.push(e));
    const u = ev.find((e) => e.kind === "remote");
    expect(u && sameInk(Y.mergeUpdates([fixture("base.yjs"), u.update]), fixture("a.yjs"))).toBe(true);
  });

  it("a note open in another window waits", async () => {
    const { a, b } = await shared();
    const before = await b.read("n.strata");
    b.elsewhere.add("n.strata");
    await a.write("n.strata", await note(fixture("a.yjs"), "id1", 10));
    await a.sweep();
    expect(await b.sweep()).toContainEqual({ kind: "status", path: "n.strata", status: { state: "queued" } });
    expect(await b.read("n.strata")).toEqual(before);
    b.elsewhere.clear();
    await b.sweep();
    expect(sameInk(await b.ink("n.strata"), fixture("a.yjs"))).toBe(true);
  });

  it("a deletion reaches the server's bin and the other device's", async () => {
    const { a, b, g } = await shared();
    await a.fs.remove("/Strata/n.strata");
    await a.sweep();
    expect(g.files()).toEqual([`.strata-trash/2026-12-09/${NOW}/n.strata`]);
    expect(await b.sweep()).toContainEqual({ kind: "trashed", path: "n.strata" });
    expect([await b.has("n.strata"), await b.has(".trash/n.strata")]).toEqual([false, true]);
    a.now += 40 * 86_400_000;
    await a.sweep();
    expect(g.files()).toEqual([]);
  });

  it("an edit beats a deletion, on either side", async () => {
    const { a, b } = await shared();
    await a.fs.remove("/Strata/n.strata");
    await b.write("n.strata", await note(fixture("b.yjs"), "id1", 20));
    for (const d of [a, b, a]) await d.sweep();
    expect(sameInk(await a.ink("n.strata"), fixture("b.yjs"))).toBe(true);
    await a.write("n.strata", await note(fixture(BOTH), "id1", 40));
    await a.sweep();
    await b.fs.remove("/Strata/n.strata");
    await b.sweep();
    expect(sameInk(await b.ink("n.strata"), fixture(BOTH))).toBe(true);
  });

  it("a write racing an upload merges and retries", async () => {
    const { a, g } = await shared();
    const theirs = await note(fixture("b.yjs"), "id1", 20);
    let race = true;
    g.before = (m, u) => {
      if (race && m === "POST" && u.includes("createUploadSession")) {
        race = false;
        g.write("n.strata", theirs);
      }
    };
    await a.write("n.strata", await note(fixture("a.yjs"), "id1", 10));
    await a.sweep();
    expect(race).toBe(false);
    expect(sameInk(await a.ink("n.strata"), fixture(BOTH))).toBe(true);
    expect(sameInk((await readStrata(g.read("n.strata")!)).doc, fixture(BOTH))).toBe(true);
  });

  it("offline keeps the queue and the files, across a restart", async () => {
    const { a, g } = await shared();
    await a.write("n.strata", await note(fixture("a.yjs"), "id1", 10));
    a.state.enqueue({ op: "upload", path: "n.strata" });
    g.before = () => Promise.reject(new TypeError("Failed to fetch"));
    expect(failed(await a.sweep().catch((e) => e), "offline")).toBe(true);
    a.state = SyncState.parse(a.saved);
    expect(a.state.queue).toEqual([{ op: "upload", path: "n.strata" }]);
    g.before = () => {};
    a.start();
    await a.sweep();
    expect(a.state.queue).toEqual([]);
    expect(sameInk((await readStrata(g.read("n.strata")!)).doc, fixture("a.yjs"))).toBe(true);
  });

  it("a damaged file on the server stops only itself", async () => {
    const { a, b, g } = await shared();
    const before = await b.read("n.strata");
    g.write("n.strata", text("not a note"));
    g.write("ok.pdf", text("fine"));
    const bad = (await b.sweep()).filter((e) => e.kind === "status" && e.status.state === "error");
    expect(bad).toMatchObject([{ path: "n.strata" }]);
    expect(await b.read("n.strata")).toEqual(before);
    expect(await b.has("ok.pdf")).toBe(true);
    await a.sweep();
    expect(g.read("n.strata")).toEqual(text("not a note"));
  });

  it("a note opened or saved while the other version downloads isn't overwritten", async () => {
    const { a, b, g } = await shared();
    const before = await b.read("n.strata");
    await a.write("n.strata", await note(fixture("a.yjs"), "id1", 10));
    await a.sweep();
    g.before = (_, u) => void (u.includes("download.test") && b.engine.open.set("n.strata", vector(fixture("base.yjs"))));
    expect((await b.sweep()).some((e) => e.kind === "remote")).toBe(true);
    expect(await b.read("n.strata")).toEqual(before);

    const c = new Dev(g, "third");
    let first = true;
    const mine = await note(fixture("b.yjs"), "id1", 20);
    g.before = async (_, u) => {
      if (!first || !u.includes("download.test")) return;
      first = false;
      await c.write("n.strata", mine);
    };
    await c.sweep();
    expect(await c.read("n.strata")).toEqual(mine);
    await c.sweep();
    expect(sameInk(await c.ink("n.strata"), fixture(BOTH))).toBe(true);
  });

  it.each([false, true])("unrelated notes with one name both stay (open: %s)", async (open) => {
    const { a, b } = pair();
    await a.write("Ideas.strata", await note(fixture("base.yjs"), "id1", 1, "Ideas"));
    await b.write("Ideas.strata", await note(fixture("other.yjs"), "id2", 2, "Ideas"));
    if (open) b.engine.open.set("Ideas.strata", undefined);
    await a.sweep();
    expect(await b.sweep()).toContainEqual({ kind: "moved", from: "Ideas.strata", to: "Ideas 2.strata", title: null, meta: true });
    if (open) {
      expect(await b.has("Ideas.strata")).toBe(false); // the tab hasn't followed yet
      b.engine.open.clear();
      b.engine.open.set("Ideas 2.strata", undefined);
      await b.sweep();
    }
    await a.sweep();
    for (const d of [a, b]) expect([await d.id("Ideas.strata"), await d.id("Ideas 2.strata")]).toEqual(["id1", "id2"]);
  });

  it.each([false, true])("a rename is followed with unsynced ink (open: %s)", async (open) => {
    const { a, b, g } = await shared();
    await b.write("n.strata", await note(fixture("b.yjs"), "id1", 5));
    if (open) b.engine.open.set("n.strata", vector(fixture("b.yjs")));
    await a.write("n.strata", await note(fixture("a.yjs"), "id1", 4));
    await a.rename("n.strata", "Trip.strata", "Trip");
    await a.sweep();
    expect(await b.sweep()).toContainEqual({ kind: "moved", from: "n.strata", to: "Trip.strata", title: "Trip", meta: false });
    if (open) {
      expect(b.engine.open.has("Trip.strata")).toBe(true);
      expect((await b.sweep()).some((e) => e.kind === "remote")).toBe(true);
      b.engine.open.clear();
    }
    await b.sweep();
    await a.sweep();
    expect([await a.names(), await b.names(), g.files()]).toEqual([["Trip.strata"], ["Trip.strata"], ["Trip.strata"]]);
    expect(sameInk(await a.ink("Trip.strata"), fixture(BOTH))).toBe(true);
  });

  it("ink added elsewhere before a rename comes along", async () => {
    const { a, b } = await shared();
    await b.write("n.strata", await note(fixture("b.yjs"), "id1", 5));
    await b.sweep();
    await a.write("n.strata", await note(fixture("a.yjs"), "id1", 4));
    await a.rename("n.strata", "Trip.strata", "Trip");
    for (const d of [a, b, a]) await d.sweep();
    for (const d of [a, b]) {
      expect(await d.names()).toEqual(["Trip.strata"]);
      expect(sameInk(await d.ink("Trip.strata"), fixture(BOTH))).toBe(true);
    }
  });

  it("a deleted note is still deleted beside a new one", async () => {
    const { a, b } = await shared();
    await a.fs.remove("/Strata/n.strata");
    await a.write("new.strata", await note(fixture("other.yjs"), "id2", 9));
    await a.sweep();
    await b.sweep();
    expect(await b.names()).toEqual(["new.strata"]);
  });

  it("a new title alone reaches the other device", async () => {
    const { a, b } = await shared();
    await a.write("n.strata", await note(fixture("base.yjs"), "id1", 50, "Better"));
    await a.sweep();
    await b.sweep();
    expect((await readStrata(await b.read("n.strata"))).manifest.title).toBe("Better");
  });

  it("share keys reach the other device, never the notes folder, and unreadable ones are left alone", async () => {
    const { a, b, g } = await shared();
    const k = (n: string): ShareKey => ({ pub: n, priv: `${n}!` });
    a.keys = { id1: [k("a")] };
    b.keys = { id1: [k("b")] };
    await a.sweep();
    expect(await b.sweep()).toContainEqual({ kind: "keys" });
    await a.sweep();
    for (const d of [a, b]) {
      expect(d.keys.id1.map((x) => x.pub).sort()).toEqual(["a", "b"]);
      expect(await d.has(".strata-keys.json")).toBe(false);
    }
    g.write(".strata-keys.json", text("[newer format]"));
    await a.write("ok.pdf", text("fine"));
    await a.sweep();
    expect(g.read(".strata-keys.json")).toEqual(text("[newer format]"));
    expect(g.files()).toContain("ok.pdf");
  });
});
