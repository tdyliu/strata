/**
 * Per-tab collaboration: joins a keyed note's room, makes share links and invite codes, and exposes presence and
 * cursors to the UI. Loaded only through `loadCollab()`; every outside effect is a `StoreDeps` call.
 */
import * as Y from "yjs";
import type { ShareKey } from "$lib/doc/manifest";
import type { NoteDoc } from "$lib/doc/note";
import { referencedAssets } from "$lib/items/intake";
import { addGrant, liveKeys } from "./grants";
import type { Live } from "./index";
import { makeShareKey, roomOf, signInvite, type Perm } from "./keys";
import type { PeerInfo, Session, SessionHost } from "./session";
import { signalingUrls, type CollabPrefs } from "./settings";

/** The part of a tab collaboration reads and writes. */
export interface CollabTab {
  id: string;
  doc: NoteDoc;
  docId: string;
  shareKeys: ShareKey[];
  files: Map<string, Uint8Array>;
}

export interface StoreDeps {
  prefs(): CollabPrefs;
  /** The tab's own save path (gives a new note its id). */
  save(tab: CollabTab): Promise<boolean>;
  /** The note's share keys this device knows; `addKeys` adds some and returns them all. Never in the note's file. */
  keys(docId: string): Promise<ShareKey[]>;
  addKeys(docId: string, keys: ShareKey[]): Promise<ShareKey[]>;
  /** Goes live without being shared: a note synced to this person's other devices. */
  auto(tab: CollabTab): boolean;
  busy(): boolean;
  /** Starts this device's LAN signaling; its `ws://` address, or null where there is none. */
  lan(): Promise<string | null>;
  lanStop(): void;
  start(h: SessionHost, room: string, groups: string[][]): Promise<Live>;
  /** A signaling connection that holds invite codes while it stays open. */
  codes(urls: string[], room: string): { putCode(code: string, token: string): void; close(): void };
  /** A guest's note was replaced by a member's full state. */
  replaceDoc(tab: CollabTab, full: Uint8Array): NoteDoc;
  name(): string;
  /** Where the browser guest page is served, without a trailing slash. */
  pagesBase: string;
}

export interface ShareOpts {
  role: "view" | "edit";
  perms: Perm[];
  expires: number | null;
  save: boolean;
}

export interface LinkInfo {
  linkId: string;
  role: "view" | "edit";
  perms: Perm[];
  expires: number | null;
}

/** Where someone is: page-local coordinates, and their in-progress stroke if the pen is down. */
export interface LivePoint {
  x: number;
  y: number;
  page: number;
  stroke?: number[];
  color?: string;
  size?: number;
}

export interface Cursor extends LivePoint {
  client: number;
  name: string;
  color: string;
  at: number;
}

/** Person colours: the DESIGN.md ink palette without highlighter yellow (too faint for a cursor). */
export const PERSON_COLORS = ["#2450A8", "#C8412E", "#4F7A2E", "#C99A2E", "#1F6E78", "#5B6568"];
/** Invite code alphabet: no 0/O or 1/I. */
const CODE_ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CURSOR_FADE_MS = 5000;

export function makeCode(): string {
  const r = crypto.getRandomValues(new Uint8Array(8));
  return [...r].map((b) => CODE_ABC[b & 31]).join("");
}

/** Share links (members write them; any guest write under `collab:` is dropped). A root array, like the grants. */
function linksArray(doc: Y.Doc): Y.Array<LinkInfo> {
  return doc.getArray<LinkInfo>("collab:links");
}

type Aw = Session["awareness"];

/**
 * Cursors and live strokes over one session's awareness. Follows the session's current awareness (a guest's is
 * replaced when its note reloads) and re-announces this person's name and colour on each.
 */
export class Presence {
  tick = $state(0);
  private aw: Aw | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private bump = () => queueMicrotask(() => this.tick++);
  /** When each person's last move got here, by this device's clock: theirs may be set differently. */
  private seen = new Map<number, { at: number; here: number }>();

  constructor(
    private get: () => Aw | null | undefined,
    private me: () => { name: string; color: string },
    private show: () => boolean,
  ) {
    this.timer = setInterval(this.bump, 1000); // fades
  }

  private sync(): Aw | null {
    const aw = this.get() ?? null;
    if (aw !== this.aw) {
      this.aw?.off("change", this.bump);
      this.aw = aw;
      aw?.on("change", this.bump);
      aw?.setLocalState({ ...this.me() });
    }
    return aw;
  }

  /** Other people's cursors and live strokes; faded ones are left out. */
  cursors(): Cursor[] {
    void this.tick;
    const aw = this.sync();
    if (!aw || !this.show()) return [];
    const now = Date.now();
    const out: Cursor[] = [];
    for (const [client, s] of aw.getStates()) {
      const st = s as { name?: string; color?: string; live?: LivePoint & { at: number } };
      if (client === aw.clientID || !st.live) continue;
      if (this.seen.get(client)?.at !== st.live.at) this.seen.set(client, { at: st.live.at, here: now });
      const at = this.seen.get(client)!.here;
      if (now - at > CURSOR_FADE_MS) continue;
      out.push({ ...st.live, at, client, name: st.name ?? "", color: st.color ?? PERSON_COLORS[0] });
    }
    return out;
  }

  /** This device's pointer (the engine throttles it to about 20 Hz, 30 Hz while drawing). */
  pointer(p: LivePoint | null) {
    const aw = this.sync();
    if (aw && this.show()) aw.setLocalStateField("live", p && { ...p, at: Date.now() });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.aw?.off("change", this.bump);
    this.aw = null;
  }
}

interface Open {
  live: Live;
  codes?: { putCode(code: string, token: string): void; close(): void };
  presence: Presence;
}

export class CollabStore {
  sessions = new Map<string, Session>();
  private open_ = new Map<string, Open>();
  private opening = new Map<string, Promise<void>>();
  /** Bumped when people or cursors change, so the UI re-reads them. */
  tick = $state(0);
  private timer: ReturnType<typeof setInterval> | null = null;
  readonly color = PERSON_COLORS[Math.floor(Math.random() * PERSON_COLORS.length)];

  constructor(private d: StoreDeps) {}

  get mode() {
    return this.d.prefs().mode;
  }

  /** Live when shared by a link, or when it syncs and this device has live editing between devices on. */
  private wanted(tab: CollabTab): boolean {
    const p = this.d.prefs();
    if (p.mode === "off") return false;
    return !!linksArray(tab.doc.ydoc).length || (p.ownDevices && this.d.auto(tab));
  }

  /** The settings, or what syncs, changed: each note joins or leaves to match. */
  apply(tabs: CollabTab[]) {
    for (const t of tabs) {
      const joining = this.opening.get(t.id);
      if (joining) void joining.then(() => this.apply([t])); // the switch may have moved again by then
      else if (this.wanted(t)) void this.open(t);
      else this.close(t);
    }
  }

  /** Joins the tab's room if it should be live; a note without a key gets one. */
  open(tab: CollabTab): Promise<void> {
    if (this.open_.has(tab.id) || !this.wanted(tab)) return Promise.resolve();
    let p = this.opening.get(tab.id);
    if (!p) {
      p = this.start(tab).finally(() => this.opening.delete(tab.id));
      this.opening.set(tab.id, p);
    }
    return p;
  }

  /** Loads the note's keys; without any, makes the first if `make`. False when it has none (or an unsaved note didn't save). */
  private async ensureKey(tab: CollabTab, make: boolean): Promise<boolean> {
    let keys = tab.docId ? await this.d.keys(tab.docId) : [];
    if (!keys.length) {
      if (!make) return false;
      const key = await makeShareKey();
      if (!tab.docId) {
        tab.docId = crypto.randomUUID();
        if (!(await this.d.save(tab))) {
          tab.docId = "";
          return false;
        }
      }
      keys = await this.d.addKeys(tab.docId, [key]);
    }
    tab.shareKeys = await liveKeys(tab.doc.ydoc, keys);
    return true;
  }

  /** Keys arrived from another device: notes they are for join again with them, unless someone is already here. */
  async learn(tabs: CollabTab[]) {
    for (const t of tabs) {
      if (!t.docId || !this.wanted(t)) continue;
      await this.opening.get(t.id);
      const had = new Set(t.shareKeys.map((k) => k.pub));
      const keys = await liveKeys(t.doc.ydoc, await this.d.keys(t.docId));
      if (keys.every((k) => had.has(k.pub)) || this.people(t.id).length) continue;
      this.close(t);
      await this.open(t);
    }
  }

  private async start(tab: CollabTab) {
    const prefs = this.d.prefs();
    // The first key is a host's to make, and a note that's only linked had one: without it, the links are someone else's.
    if (!(await this.ensureKey(tab, prefs.mode === "host" && prefs.ownDevices && this.d.auto(tab)))) return;
    const room = await roomOf(tab.docId);
    const groups = [signalingUrls(prefs)];
    // Only a share link carries this device's LAN address, so without one the LAN server has no use.
    if (prefs.mode === "host" && linksArray(tab.doc.ydoc).length) {
      const lan = await this.d.lan();
      if (lan) groups.push([lan]);
    }
    const h: SessionHost = {
      doc: tab.doc,
      files: tab.files,
      busy: () => this.d.busy(),
      me: { member: tab.shareKeys },
      name: this.d.name(),
      color: this.color,
      maxPeople: prefs.maxPeople,
      assets: () => referencedAssets(h.doc),
      onAsset: (path, bytes) => void tab.files.set(path, bytes),
      onDenied: () => {},
      onSaved: () => {},
      onEnded: () => this.close(tab),
      reset: (full) => (h.doc = this.d.replaceDoc(tab, full)),
      now: () => Date.now(),
    };
    const live = await this.d.start(h, room, groups);
    const presence = new Presence(
      () => live.session.awareness,
      () => ({ name: h.name, color: h.color }),
      () => this.d.prefs().showCursors,
    );
    this.sessions.set(tab.id, live.session);
    this.open_.set(tab.id, { live, presence });
    this.timer ??= setInterval(() => this.tick++, 1000); // peers joining or leaving
    this.tick++;
  }

  /** Leaves the tab's room (tab closed, or sharing reset). */
  close(tab: { id: string }) {
    const o = this.open_.get(tab.id);
    if (!o) return void this.opening.get(tab.id)?.then(() => this.open_.has(tab.id) && this.close(tab)); // closed while joining
    this.open_.delete(tab.id);
    this.sessions.delete(tab.id);
    o.presence.stop();
    o.codes?.close();
    o.live.close();
    if (!this.open_.size) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.d.lanStop();
    }
    this.tick++;
  }

  closeAll() {
    for (const id of [...this.open_.keys()]) this.close({ id });
  }

  /** Makes a share link (and the note's first key). Hosts only. */
  async share(tab: CollabTab, o: ShareOpts): Promise<{ link: string; appLink: string; code: string }> {
    const prefs = this.d.prefs();
    if (prefs.mode !== "host") throw new Error("Sharing is turned off on this device");
    await this.opening.get(tab.id);
    if (!(await this.ensureKey(tab, true))) throw new Error("Save the note to share it");
    if (!linksArray(tab.doc.ydoc).length) this.close(tab); // live without LAN so far: join again with it
    const room = await roomOf(tab.docId);
    const lan = (await this.d.lan()) ?? undefined;
    const linkId = crypto.randomUUID();
    const urls = signalingUrls(prefs);
    const token = await signInvite({ room, linkId, role: o.role, perms: o.perms, expires: o.expires, signaling: urls, lan, save: o.save }, tab.shareKeys[0]);
    linksArray(tab.doc.ydoc).push([{ linkId, role: o.role, perms: o.perms, expires: o.expires }]);
    await this.open(tab);
    const code = makeCode();
    const op = this.open_.get(tab.id);
    let c = op?.codes;
    if (!c) {
      c = this.d.codes(urls, `codes-${room}`);
      if (op) op.codes = c;
    }
    c.putCode(code, token);
    return { link: `${this.d.pagesBase}/join#${token}`, appLink: `strata://join#${token}`, code };
  }

  links(tab: CollabTab): LinkInfo[] {
    void this.tick; // re-read when the doc changes
    return linksArray(tab.doc.ydoc).toArray();
  }

  async revoke(tab: CollabTab, linkId: string) {
    await addGrant(tab.doc.ydoc, { t: "revoke", linkId }, tab.shareKeys[0]);
    const a = linksArray(tab.doc.ydoc);
    const i = a.toArray().findIndex((l) => l.linkId === linkId);
    if (i >= 0) a.delete(i, 1);
  }

  async setGuest(tab: CollabTab, guest: string, role: "view" | "edit", perms: Perm[]) {
    await addGrant(tab.doc.ydoc, { t: "role", guest, role, perms }, tab.shareKeys[0]);
  }

  async removeGuest(tab: CollabTab, guest: string) {
    await addGrant(tab.doc.ydoc, { t: "remove", guest }, tab.shareKeys[0]);
  }

  /** A new key: every old link and guest stops working. The caller confirms first. */
  async resetSharing(tab: CollabTab) {
    const key = await makeShareKey();
    this.close(tab);
    tab.shareKeys = [key];
    await this.d.addKeys(tab.docId, [key]); // the old ones stay known, and the reset below retires them
    await addGrant(tab.doc.ydoc, { t: "reset" }, key);
    const a = linksArray(tab.doc.ydoc);
    a.delete(0, a.length);
    if (!(await this.d.save(tab))) throw new Error("Couldn't save the new key");
    await this.open(tab);
  }

  people(tabId: string): PeerInfo[] {
    void this.tick;
    return this.sessions.get(tabId)?.peers() ?? [];
  }

  presence(tabId: string): Presence | null {
    void this.tick;
    return this.open_.get(tabId)?.presence ?? null;
  }

  /** Pen-up: remote work held while drawing is applied. */
  flush() {
    for (const s of this.sessions.values()) s.flush();
  }
}
