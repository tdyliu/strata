/**
 * One note's collaboration session: handshakes, Yjs sync and awareness, permission checks and assets, over any
 * set of peer channels (WebRTC in the app, in-memory pairs in tests). Every peer enforces the rules itself.
 */
import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";
import type { ShareKey } from "$lib/doc/manifest";
import { REMOTE, type NoteDoc } from "$lib/doc/note";
import { AssetAssembler, chunks } from "./assets";
import { checkUpdate } from "./filter";
import { accessOf, addGrant, authorOf, grantsArray, readGrants, type Access, type Grant } from "./grants";
import { checkMember, guestId, proveMember, readInvite, signWith, verifyWith, type Invite } from "./keys";
import type { Channel } from "./registry";
import { decode, encode, type Msg } from "./wire";

export interface SessionHost {
  doc: NoteDoc;
  /** The note's container entries (assets/…); received assets are added here. */
  files: Map<string, Uint8Array>;
  /** The pen is down: remote work waits for `Session.flush()`. */
  busy(): boolean;
  me: { member?: ShareKey[]; invite?: Invite; inviteToken?: string; guestKey?: ShareKey };
  name: string;
  color: string;
  maxPeople: number;
  /** Asset paths (`assets/<sha>.<ext>`) the note uses now. */
  assets(): Set<string>;
  onAsset(path: string, bytes: Uint8Array): void;
  onDenied(need: string): void;
  onSaved(by: string): void;
  onEnded?(reason: string): void;
  onAccess?(a: Access): void;
  /** Replace the note with this full state (a guest joining, or recovering from a denied edit). */
  reset(full: Uint8Array): NoteDoc;
  now(): number;
}

export interface PeerInfo {
  id: string;
  name: string;
  color: string;
  access: Access;
  guest?: string;
}

const NONE: Access = { role: "none", perms: new Set(), until: null };
const RETRY_MS = 1000;

class Peer {
  id = crypto.randomUUID();
  name = "";
  color = "";
  client = -1;
  member = false;
  invite?: Invite;
  guest?: string;
  access: Access = NONE;
  authed = false;
  challenge = crypto.getRandomValues(new Uint8Array(32));
  queue: Promise<void> = Promise.resolve();
  expiry?: ReturnType<typeof setTimeout>;
  retries = 0;
  closed = false;
  constructor(readonly ch: Channel) {}
}

export class Session {
  private peerList = new Set<Peer>();
  private grants: Grant[] = [];
  private held: (() => void)[] = [];
  private assembler = new AssetAssembler();
  private wanted = new Map<string, string>(); // sha -> path
  private asked = new Set<string>();
  /** A guest has no state of its own until a member sends the note (and again after a denied edit). */
  private joining: boolean;
  private resetFrom: Peer | null = null;
  private myGuest: string | null = null;
  private ended = false;
  private selfExpiry?: ReturnType<typeof setTimeout>;
  private unbind: (() => void) | null = null;
  awareness!: awarenessProtocol.Awareness;

  constructor(private h: SessionHost) {
    this.joining = !h.me.member;
    this.bind(h.doc);
    if (h.me.guestKey) void guestId(h.me.guestKey.pub).then((g) => (this.myGuest = g));
    const exp = h.me.invite?.expires;
    if (!h.me.member && exp != null) this.selfExpiry = setTimeout(() => this.end("expired"), Math.max(0, exp - h.now()));
  }

  private get doc() {
    return this.h.doc;
  }

  private get isMember() {
    return !!this.h.me.member?.length;
  }

  private pubs(): string[] {
    return this.h.me.member?.map((k) => k.pub) ?? (this.h.me.invite ? [this.h.me.invite.pub] : []);
  }

  private bind(doc: NoteDoc) {
    this.unbind?.();
    const onUpdate = (u: Uint8Array, origin: unknown) => {
      if (origin === REMOTE || this.joining) return;
      this.broadcast({ t: "update", update: u });
    };
    const grants = grantsArray(doc.ydoc);
    const onCollab = () => void this.refreshGrants();
    doc.ydoc.on("update", onUpdate);
    grants.observe(onCollab);
    this.awareness?.destroy();
    const aw = new awarenessProtocol.Awareness(doc.ydoc);
    aw.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin !== "local") return;
      this.broadcast({ t: "aware", update: awarenessProtocol.encodeAwarenessUpdate(aw, [...added, ...updated, ...removed]) });
    });
    this.awareness = aw;
    this.unbind = () => {
      doc.ydoc.off("update", onUpdate);
      grants.unobserve(onCollab);
    };
    void this.refreshGrants();
  }

  addPeer(ch: Channel, _initiator: boolean) {
    if (this.ended) return ch.close();
    const p = new Peer(ch);
    this.peerList.add(p);
    ch.onMessage((b) => {
      const m = decode(b);
      if (m) p.queue = p.queue.then(() => this.handle(p, m)).catch(() => {});
    });
    ch.onClose(() => this.drop(p));
    this.send(p, { t: "hello", v: 1, challenge: p.challenge });
  }

  peers(): PeerInfo[] {
    return [...this.peerList].filter((p) => p.authed).map((p) => ({ id: p.id, name: p.name, color: p.color, access: p.access, guest: p.guest }));
  }

  /** Signs and adds a grant (members only). */
  async grant(g: Grant): Promise<void> {
    const k = this.h.me.member?.[0];
    if (!k) throw new Error("only members can change permissions");
    await addGrant(this.doc.ydoc, g, k);
  }

  /** Applies held remote work in arrival order; call on pen-up. */
  flush() {
    if (this.h.busy()) return;
    const all = this.held;
    this.held = [];
    for (const f of all) f();
  }

  destroy() {
    this.ended = true;
    clearTimeout(this.selfExpiry);
    for (const p of this.peerList) {
      clearTimeout(p.expiry);
      p.ch.close();
    }
    this.peerList.clear();
    this.unbind?.();
    this.awareness.destroy();
  }

  // ---- internals ----

  private send(p: Peer, m: Msg) {
    if (!p.closed) p.ch.send(encode(m));
  }

  private broadcast(m: Msg) {
    const b = encode(m);
    for (const p of this.peerList) if (p.authed && !p.closed) p.ch.send(b);
  }

  private later(f: () => void) {
    this.held.push(f);
    this.flush();
  }

  private drop(p: Peer) {
    if (p.closed) return;
    p.closed = true;
    clearTimeout(p.expiry);
    this.peerList.delete(p);
    if (p.client >= 0) awarenessProtocol.removeAwarenessStates(this.awareness, [p.client], "close");
  }

  private kick(p: Peer, reason: string) {
    this.send(p, { t: "bye", reason });
    p.ch.close();
    this.drop(p);
  }

  private end(reason: string) {
    if (this.ended) return;
    this.h.onEnded?.(reason);
    this.destroy();
  }

  private authors(): Map<number, string> {
    const m = authorOf(this.grants);
    for (const p of this.peerList) if (p.authed && p.guest && p.client >= 0) m.set(p.client, p.guest);
    if (this.myGuest) m.set(this.doc.ydoc.clientID, this.myGuest);
    return m;
  }

  /** A guest's client id must be new, or already its own: else it could pass off others' work as its own. */
  private mayClaim(p: Peer, client: number): boolean {
    if (p.member) return true;
    if (client === this.doc.ydoc.clientID) return false;
    const by = this.authors().get(client);
    if (by !== undefined) return by === p.guest;
    if (Y.getState(this.doc.ydoc.store, client) > 0) return false;
    return ![...this.peerList].some((x) => x !== p && x.client === client);
  }

  private grantReads = 0;

  private async refreshGrants() {
    // Reads verify signatures asynchronously and can finish out of order: only the latest may land.
    const n = ++this.grantReads;
    const g = await readGrants(this.doc.ydoc, this.pubs());
    if (n !== this.grantReads || this.ended) return;
    this.grants = g;
    for (const p of this.peerList) if (p.authed) this.reevaluate(p);
    if (!this.isMember && this.h.me.invite) {
      const mine = accessOf({ member: false, invite: this.h.me.invite, guest: this.myGuest ?? undefined }, this.grants, this.h.now(), this.pubs());
      this.h.onAccess?.(mine);
      if (mine.role === "none" && !this.joining) this.end("removed");
    }
  }

  private reevaluate(p: Peer) {
    if (p.member) return;
    p.access = accessOf({ member: false, invite: p.invite, guest: p.guest }, this.grants, this.h.now(), this.pubs());
    clearTimeout(p.expiry);
    if (p.access.role === "none") {
      const expired = p.invite?.expires != null && p.invite.expires <= this.h.now();
      return this.kick(p, expired ? "expired" : "removed");
    }
    if (p.access.until != null) p.expiry = setTimeout(() => this.reevaluate(p), Math.max(0, p.access.until - this.h.now()) + 5);
  }

  private async authMsg(challenge: Uint8Array): Promise<Msg> {
    const base = { t: "auth" as const, client: this.doc.ydoc.clientID, name: this.h.name, color: this.h.color };
    const keys = this.h.me.member;
    if (keys?.length) return { ...base, member: (await Promise.all(keys.map((k) => proveMember(challenge, k)))).join(" ") };
    const gk = this.h.me.guestKey!;
    return { ...base, invite: this.h.me.inviteToken, guestPub: gk.pub, guestSig: await signWith(gk.priv, challenge) };
  }

  private async verify(p: Peer, m: Extract<Msg, { t: "auth" }>): Promise<boolean> {
    if (m.member) {
      for (const proof of m.member.split(" ")) {
        if (await checkMember(p.challenge, proof, this.pubs())) {
          p.member = true;
          p.access = accessOf({ member: true }, [], 0, []);
          return true;
        }
      }
      return false;
    }
    if (!m.invite || !m.guestPub || !m.guestSig) return false;
    const inv = await readInvite(m.invite);
    if (!inv || !(await verifyWith(m.guestPub, p.challenge, m.guestSig))) return false;
    p.invite = inv;
    p.guest = await guestId(m.guestPub);
    p.access = accessOf({ member: false, invite: inv, guest: p.guest }, this.grants, this.h.now(), this.pubs());
    return p.access.role !== "none";
  }

  private async handle(p: Peer, m: Msg) {
    // A member's goodbye still counts when the channel closed right behind it (it says why: removed, expired…).
    if (this.ended || (p.closed && m.t !== "bye")) return;
    switch (m.t) {
      case "hello":
        return this.send(p, await this.authMsg(m.challenge));
      case "again":
        p.challenge = crypto.getRandomValues(new Uint8Array(32));
        return this.send(p, { t: "hello", v: 1, challenge: p.challenge });
      case "auth": {
        const first = !p.authed;
        if (!(await this.verify(p, m))) return this.kick(p, "denied");
        if (first && [...this.peerList].filter((x) => x.authed).length + 2 > this.h.maxPeople) return this.kick(p, "full");
        if (!this.mayClaim(p, m.client)) return this.kick(p, "denied");
        p.name = m.name;
        p.color = m.color;
        p.client = m.client;
        p.authed = true;
        this.reevaluate(p);
        if (p.closed) return;
        if (this.isMember && p.guest && !this.grants.some((g) => g.t === "client" && g.client === m.client)) {
          await this.grant({ t: "client", client: m.client, guest: p.guest });
        }
        // After every auth (a guest re-binds its client id after a reset), catch up on what was trimmed meanwhile.
        if (this.joining) {
          if (first && p.member && !this.resetFrom) this.askFull(p);
        } else this.send(p, { t: "sync1", sv: Y.encodeStateVector(this.doc.ydoc) });
        if (first) {
          const states = [...this.awareness.getStates().keys()];
          if (states.length) this.send(p, { t: "aware", update: awarenessProtocol.encodeAwarenessUpdate(this.awareness, states) });
        }
        return;
      }
      case "bye":
        if (p.member && ["removed", "expired", "denied", "full"].includes(m.reason)) this.end(m.reason);
        p.ch.close();
        return this.drop(p);
    }
    if (!p.authed) return;
    switch (m.t) {
      case "sync1":
        if (!this.joining) this.send(p, { t: "sync2", update: Y.encodeStateAsUpdate(this.doc.ydoc, m.sv) });
        return;
      case "sync2":
        if (this.resetFrom === p) return this.finishReset(m.update);
        return this.incoming(p, m.update);
      case "update":
        if (this.joining) return;
        return this.incoming(p, m.update);
      case "aware":
        return awarenessProtocol.applyAwarenessUpdate(this.awareness, m.update, p);
      case "need": {
        const name = [...this.h.files.keys()].find((k) => k.startsWith(`assets/${m.hash}.`));
        if (name) for (const c of chunks(m.hash, this.h.files.get(name)!)) this.send(p, c);
        return;
      }
      case "chunk": {
        if (!this.wanted.has(m.hash)) return;
        const done = await this.assembler.add(m).catch(() => null);
        if (!done) return;
        const path = this.wanted.get(done.hash);
        if (!path) return;
        this.wanted.delete(done.hash);
        this.later(() => {
          this.h.files.set(path, done.bytes);
          this.h.onAsset(path, done.bytes);
          if (this.isMember && !p.member) this.ack(p);
        });
        return;
      }
      case "ack":
        return this.checkSaved(p, m);
      case "denied":
        if (!p.member || this.resetFrom) return;
        this.h.onDenied(m.need);
        this.joining = true;
        return this.askFull(p);
    }
  }

  private askFull(p: Peer) {
    this.resetFrom = p;
    this.send(p, { t: "sync1", sv: Y.encodeStateVector(new Y.Doc()) });
  }

  private finishReset(full: Uint8Array) {
    this.later(() => {
      this.resetFrom = null;
      this.joining = false;
      const doc = this.h.reset(full);
      this.bind(doc);
      this.requestAssets(null);
      for (const p of this.peerList) if (p.authed) this.send(p, { t: "again" });
    });
  }

  private incoming(p: Peer, update: Uint8Array) {
    const r = p.member ? { ok: true as const, update } : checkUpdate(this.doc.ydoc, update, p.access, p.guest ?? "", this.authors());
    if (!r.ok) {
      if (r.need === "unknown") {
        if (p.retries++ < 5) setTimeout(() => this.send(p, { t: "sync1", sv: Y.encodeStateVector(this.doc.ydoc) }), RETRY_MS);
        return;
      }
      return this.send(p, { t: "denied", need: r.need });
    }
    p.retries = 0;
    this.later(() => {
      this.doc.applyRemote(r.update);
      this.requestAssets(p);
      if (this.isMember && !p.member) this.ack(p);
    });
  }

  private requestAssets(prefer: Peer | null) {
    for (const path of this.h.assets()) {
      if (this.h.files.has(path)) continue;
      const sha = path.slice("assets/".length).split(".")[0];
      this.wanted.set(sha, path);
      if (this.asked.has(sha)) continue;
      const to = prefer?.authed ? prefer : [...this.peerList].find((x) => x.authed && x.member);
      if (!to) continue;
      this.asked.add(sha);
      this.send(to, { t: "need", hash: sha });
      setTimeout(() => this.asked.delete(sha), 10_000);
    }
  }

  private ack(p: Peer) {
    const assets = [...this.h.files.keys()].filter((k) => k.startsWith("assets/")).map((k) => k.slice(7).split(".")[0]);
    this.send(p, { t: "ack", sv: Y.encodeStateVector(this.doc.ydoc), assets });
  }

  private checkSaved(p: Peer, m: Extract<Msg, { t: "ack" }>) {
    if (!p.member || this.joining) return;
    const me = this.doc.ydoc.clientID;
    const have = Y.decodeStateVector(m.sv).get(me) ?? 0;
    if (have < Y.getState(this.doc.ydoc.store, me)) return;
    const theirs = new Set(m.assets);
    for (const path of this.h.assets()) {
      if (this.h.files.has(path) && !theirs.has(path.slice(7).split(".")[0])) return;
    }
    this.h.onSaved(p.name);
  }
}
