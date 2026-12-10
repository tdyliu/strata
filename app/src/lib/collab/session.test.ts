import { describe, expect, it } from "vitest";
import { LEGACY } from "../brush/defaults";
import type { ShareKey } from "../doc/manifest";
import { NoteDoc } from "../doc/note";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke, type Stroke } from "../ink/stroke";
import { referencedAssets } from "../items/intake";
import { pair, until } from "./fake";
import { makeGuestKey, makeShareKey, PERMS, signInvite, type Invite, type Perm } from "./keys";
import { Session, type SessionHost } from "./session";

function stroke(id: string): Stroke {
  const points: number[] = [];
  for (let i = 0; i < 10; i++) points.push(i * 3, i, 0.5, 10, -5, i * 4);
  return buildStroke({ id, brush: "pen", def: LEGACY.pen, color: "#2450A8", size: 4, pressure: DEFAULT_PRESSURE, points });
}

const box = { x: 50, y: 60, w: 40, h: 30, rot: 0, opacity: 1 };

async function sha(b: Uint8Array) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

interface Who {
  host: SessionHost & { busyNow: boolean };
  s: Session;
  events: string[];
}

function make(doc: NoteDoc, me: SessionHost["me"], name: string, maxPeople = 12): Who {
  const events: string[] = [];
  const host: Who["host"] = {
    doc,
    files: new Map(),
    busyNow: false,
    busy: () => host.busyNow,
    me,
    name,
    color: "#123456",
    maxPeople,
    assets: () => referencedAssets(host.doc),
    onAsset: (path) => events.push(`asset ${path}`),
    onDenied: (need) => events.push(`denied ${need}`),
    onSaved: (by) => events.push(`saved ${by}`),
    onEnded: (reason) => events.push(`ended ${reason}`),
    reset(full) {
      host.doc = NoteDoc.load(full);
      events.push("reset");
      return host.doc;
    },
    now: () => Date.now(),
  };
  return { host, s: new Session(host), events };
}

const member = (key: ShareKey, doc = NoteDoc.create(), maxPeople = 12) => make(doc, { member: [key] }, "M", maxPeople);

async function guest(key: ShareKey, o: Partial<Omit<Invite, "pub">> = {}): Promise<Who> {
  const token = await signInvite({ room: "r", linkId: "L1", role: "edit", perms: [...PERMS], expires: null, signaling: [], save: false, ...o }, key);
  const { readInvite } = await import("./keys");
  const invite = (await readInvite(token))!;
  return make(NoteDoc.create(), { invite, inviteToken: token, guestKey: await makeGuestKey() }, "G");
}

function link(a: Who, b: Who) {
  const [x, y] = pair();
  a.s.addPeer(x, true);
  b.s.addPeer(y, false);
}

const ids = (w: Who) => w.host.doc.strokes(0).map((m) => String(m.get("id"))).sort().join(",");
const live = (g: Who) => g.events.includes("reset");

describe("Session", () => {
  it("member and edit guest converge after concurrent strokes", async () => {
    const k = await makeShareKey();
    const m = member(k);
    const g = await guest(k);
    link(m, g);
    await until(() => live(g));
    m.host.doc.addStrokes(0, [stroke("a")]);
    g.host.doc.addStrokes(0, [stroke("b")]);
    await until(() => ids(m).split(",").length === 2 && ids(m) === ids(g));
  });

  it('view guest\'s update is dropped and it gets "denied"', async () => {
    const k = await makeShareKey();
    const m = member(k);
    const g = await guest(k, { role: "view", perms: [] });
    link(m, g);
    await until(() => live(g));
    g.host.doc.addStrokes(0, [stroke("b")]);
    await until(() => g.events.includes("denied view"));
    expect(m.host.doc.strokes(0).length).toBe(0);
  });

  it("revoke grant disconnects the guest on every peer", { repeats: 20 }, async () => {
    const k = await makeShareKey();
    const m1 = member(k);
    const m2 = member(k, NoteDoc.load(m1.host.doc.encode()));
    const g = await guest(k);
    link(m1, m2);
    link(m1, g);
    link(m2, g);
    await until(() => m1.s.peers().length === 2 && m2.s.peers().length === 2);
    await m1.s.grant({ t: "revoke", linkId: "L1" });
    await until(() => m1.s.peers().length === 1 && m2.s.peers().length === 1);
    await until(() => g.events.some((e) => e.startsWith("ended")));
  });

  it("expiry disconnects with no further traffic", async () => {
    const k = await makeShareKey();
    const m = member(k);
    const g = await guest(k, { expires: Date.now() + 400 });
    link(m, g);
    await until(() => m.s.peers().length === 1);
    await until(() => m.s.peers().length === 0, 1500);
    await until(() => g.events.includes("ended expired"), 1500);
  });

  it("pen down holds remote updates and an asset, applied in order on pen-up", async () => {
    const k = await makeShareKey();
    const m = member(k);
    const g = await guest(k);
    link(m, g);
    await until(() => live(g));
    const png = crypto.getRandomValues(new Uint8Array(30_000));
    const h = await sha(png);
    m.host.files.set(`assets/${h}.png`, png);
    g.host.busyNow = true;
    m.host.doc.addStrokes(0, [stroke("a")]);
    m.host.doc.addItem(0, { ...box, kind: "image", asset: h, ext: "png" });
    m.host.doc.addStrokes(0, [stroke("c")]);
    await new Promise((r) => setTimeout(r, 150));
    expect(g.host.doc.strokes(0).length).toBe(0);
    expect(g.events.filter((e) => e.startsWith("asset"))).toEqual([]);
    g.host.busyNow = false;
    g.s.flush();
    expect(g.host.doc.strokes(0).length).toBe(2);
    expect(g.host.doc.items(0).length).toBe(1);
    await until(() => g.events.includes(`asset assets/${h}.png`));
  });

  it("guest image asset reaches the member; onSaved fires only after the ack covers the state and the asset", async () => {
    const k = await makeShareKey();
    const m = member(k);
    const g = await guest(k);
    link(m, g);
    await until(() => live(g));
    const png = crypto.getRandomValues(new Uint8Array(40_000));
    const h = await sha(png);
    g.host.files.set(`assets/${h}.png`, png);
    g.events.length = 0;
    g.host.doc.addItem(0, { ...box, kind: "image", asset: h, ext: "png" });
    await until(() => g.events.includes("saved M"));
    expect(m.host.files.get(`assets/${h}.png`)).toEqual(png);
    expect(m.events).toContain(`asset assets/${h}.png`);
  });

  it("ninth connection refused when maxPeople is 8", async () => {
    const k = await makeShareKey();
    const m = member(k, NoteDoc.create(), 8);
    const gs: Who[] = [];
    for (let i = 0; i < 8; i++) {
      const g = await guest(k);
      gs.push(g);
      link(m, g);
    }
    await until(() => m.s.peers().length === 7);
    await until(() => gs.some((g) => g.events.includes("ended full")));
    await new Promise((r) => setTimeout(r, 50));
    expect(m.s.peers().length).toBe(7);
  });

  it("denied mixed update leaves the guest doc equal to the member doc", async () => {
    const k = await makeShareKey();
    const m = member(k);
    m.host.doc.addStrokes(0, [stroke("m")]);
    const g = await guest(k, { perms: ["ink"] as Perm[] });
    link(m, g);
    await until(() => live(g));
    g.host.doc.group(() => {
      g.host.doc.addStrokes(0, [stroke("g")]);
      g.host.doc.addPage(1);
    });
    await until(() => g.events.includes("denied pages"));
    await until(() => g.events.filter((e) => e === "reset").length === 2);
    expect(g.host.doc.pages.length).toBe(m.host.doc.pages.length);
    expect(ids(g)).toBe(ids(m));
    // Later edits still go through.
    g.host.doc.addStrokes(0, [stroke("g2")]);
    await until(() => m.host.doc.strokes(0).length === 2);
  });

  it("a guest can't claim a member's client id", async () => {
    const k = await makeShareKey();
    const m = member(k);
    m.host.doc.addStrokes(0, [stroke("a")]);
    const g = await guest(k, { perms: ["ink"] });
    g.host.doc.ydoc.clientID = m.host.doc.ydoc.clientID;
    link(m, g);
    await until(() => g.events.includes("ended denied"));
    expect(m.s.peers().length).toBe(0);
  });
});
