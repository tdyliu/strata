/**
 * A guest's side of a shared note: reads the invite, joins the room, and swaps in the member's note when it
 * arrives. Used by the /join page in a browser and by `strata://join` links in the app.
 */
import { LOAD, NoteDoc, REMOTE } from "$lib/doc/note";
import { referencedAssets } from "$lib/items/intake";
import type { Access } from "./grants";
import type { Live } from "./index";
import { makeGuestKey, readInvite, type Invite, type Perm } from "./keys";
import type { SessionHost } from "./session";
import type { ShareKey } from "$lib/doc/manifest";
import { PERSON_COLORS, Presence } from "./store.svelte";

export interface GuestDeps {
  start(h: SessionHost, room: string, groups: string[][]): Promise<Live>;
  now(): number;
  busy?(): boolean;
}

export { allowedTools, EDIT_TOOLS, type ToolId } from "./tools";

const KEY_STORE = "strata.guestKey";
const NAME_STORE = "strata.guestName";

export function savedName(): string {
  try {
    return localStorage.getItem(NAME_STORE) ?? "";
  } catch {
    return "";
  }
}

/** One device key per browser, so a guest keeps its identity (and the host's grants) across visits. */
async function guestKey(): Promise<ShareKey> {
  try {
    const k = JSON.parse(localStorage.getItem(KEY_STORE) ?? "null") as ShareKey | null;
    if (k?.pub && k.priv) return k;
  } catch {
    /* a new one */
  }
  const k = await makeGuestKey();
  try {
    localStorage.setItem(KEY_STORE, JSON.stringify(k));
  } catch {
    /* private mode: a key per visit */
  }
  return k;
}

const DENIED: Record<string, string> = {
  ink: "You can't draw in this note",
  text: "You can't add text here",
  images: "You can't add pictures here",
  pages: "You can't add or remove pages here",
  others: "You can only change your own work here",
  view: "This note is view only",
};

export class GuestStore {
  state: "loading" | "waiting" | "live" | "ended" | "invalid" = $state("loading");
  role: "view" | "edit" = $state("view");
  perms: Set<Perm> = $state(new Set());
  /** Who last confirmed having the guest's work, or null. */
  saved: string | null = $state(null);
  /** The guest changed something no member has confirmed yet. */
  behind = $state(false);
  notice = $state("");
  ended = $state("");
  invite: Invite | null = $state(null);
  doc: NoteDoc = $state.raw(NoteDoc.create());
  files = new Map<string, Uint8Array>();
  /** The note was replaced (a member's copy arrived, or a denied edit was rolled back). */
  onDoc: (doc: NoteDoc) => void = () => {};
  private live: Live | null = null;
  readonly color = PERSON_COLORS[Math.floor(Math.random() * PERSON_COLORS.length)];
  private name = "";
  readonly presence = new Presence(
    () => this.live?.session.awareness,
    () => ({ name: this.name, color: this.color }),
    () => true,
  );
  private watching: NoteDoc | null = null;

  constructor(private d: GuestDeps) {}

  get session() {
    return this.live?.session ?? null;
  }

  async start(token: string, name: string): Promise<void> {
    const inv = await readInvite(token);
    if (!inv) return void (this.state = "invalid");
    this.invite = inv;
    this.role = inv.role;
    this.perms = new Set(inv.perms);
    if (inv.expires !== null && inv.expires <= this.d.now()) {
      this.ended = "This link has expired";
      return void (this.state = "ended");
    }
    this.name = name;
    try {
      localStorage.setItem(NAME_STORE, name);
    } catch {
      /* not remembered */
    }
    const h: SessionHost = {
      doc: this.doc,
      files: this.files,
      busy: () => this.d.busy?.() ?? false,
      me: { invite: inv, inviteToken: token, guestKey: await guestKey() },
      name,
      color: this.color,
      maxPeople: 16,
      assets: () => referencedAssets(h.doc),
      onAsset: (path, bytes) => void this.files.set(path, bytes),
      onDenied: (need) => (this.notice = DENIED[need] ?? "That change wasn't allowed"),
      onSaved: (by) => {
        this.saved = by;
        this.behind = false;
      },
      onEnded: (reason) => {
        this.ended = reason === "expired" ? "This link has expired" : reason === "removed" ? "The host removed you from this note" : "The session ended";
        this.state = "ended";
      },
      onAccess: (a: Access) => {
        if (a.role === "view" || a.role === "edit") this.role = a.role;
        this.perms = new Set(a.perms);
      },
      reset: (full) => {
        const old = this.doc;
        this.doc = h.doc = NoteDoc.load(full);
        this.watch(this.doc);
        this.state = "live";
        this.onDoc(this.doc);
        old.destroy();
        return this.doc;
      },
      now: () => this.d.now(),
    };
    this.state = "waiting";
    const groups = [inv.signaling, ...(inv.lan ? [[inv.lan]] : [])];
    this.live = await this.d.start(h, inv.room, groups);
  }

  /** Local edits make the guest "behind" until a member acknowledges them. */
  private watch(doc: NoteDoc) {
    this.watching = doc;
    doc.ydoc.on("update", (_u: Uint8Array, origin: unknown) => {
      if (this.watching === doc && origin !== REMOTE && origin !== LOAD) this.behind = true;
    });
  }

  leave() {
    this.presence.stop();
    this.live?.close();
    this.live = null;
    if (this.state !== "invalid") this.state = "ended";
  }
}
