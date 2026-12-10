/**
 * Signed permission records in the Yjs doc (`collab.grants`). Every peer verifies them against keys it trusts,
 * so a guest who writes there changes nothing.
 */
import * as Y from "yjs";
import { PERMS, signWith, verifyWith, type Invite, type Perm } from "./keys";

export type Grant =
  | { t: "revoke"; linkId: string }
  | { t: "role"; guest: string; role: "view" | "edit"; perms: Perm[] }
  | { t: "remove"; guest: string }
  | { t: "client"; client: number; guest: string }
  | { t: "reset" };

interface Signed {
  g: Grant;
  at: number;
  sig: string;
}

const bytes = (g: Grant, at: number) => new TextEncoder().encode(JSON.stringify({ g, at }));

/**
 * The grants: a root array, so two members adding the first grant at once merge. (An array created under a map
 * key would conflict, and the losing array's grants, a revoke among them, would vanish.)
 */
export const GRANTS = "collab:grants";
export function grantsArray(doc: Y.Doc): Y.Array<Signed> {
  return doc.getArray<Signed>(GRANTS);
}

export async function addGrant(doc: Y.Doc, g: Grant, key: { pub: string; priv: string }): Promise<void> {
  const at = Date.now();
  const sig = await signWith(key.priv, bytes(g, at));
  grantsArray(doc).push([{ g, at, sig }]);
}

/** Grants with a valid signature from one of `pubs`, oldest first. */
/**
 * The share keys still in force. "Reset sharing" leaves only the key that signed the latest reset; a sync merge
 * unions the manifest's keys and could otherwise bring the old ones, and the links they signed, back.
 */
export async function liveKeys<K extends { pub: string }>(doc: Y.Doc, keys: K[]): Promise<K[]> {
  let last: { at: number; pub: string } | null = null;
  for (const s of grantsArray(doc).toArray()) {
    if (s?.g?.t !== "reset" || typeof s.sig !== "string" || typeof s.at !== "number" || (last && s.at < last.at)) continue;
    for (const k of keys) {
      if (await verifyWith(k.pub, bytes(s.g, s.at), s.sig)) {
        last = { at: s.at, pub: k.pub };
        break;
      }
    }
  }
  return last ? keys.filter((k) => k.pub === last!.pub) : keys;
}

export async function readGrants(doc: Y.Doc, pubs: string[]): Promise<Grant[]> {
  const a = grantsArray(doc);
  const ok: Signed[] = [];
  for (const s of a.toArray() as Signed[]) {
    if (!s || typeof s.sig !== "string" || typeof s.at !== "number" || !s.g) continue;
    const data = bytes(s.g, s.at);
    for (const p of pubs) {
      if (await verifyWith(p, data, s.sig)) {
        ok.push(s);
        break;
      }
    }
  }
  return ok.sort((x, y) => x.at - y.at).map((s) => s.g);
}

export interface Access {
  role: "member" | "view" | "edit" | "none";
  perms: Set<Perm>;
  until: number | null;
}

const NONE: Access = { role: "none", perms: new Set(), until: null };

/** What a peer may do now. `pubs` are the keys this device trusts. */
export function accessOf(peer: { member: boolean; invite?: Invite; guest?: string }, grants: Grant[], now: number, pubs: string[]): Access {
  if (peer.member) return { role: "member", perms: new Set(PERMS), until: null };
  const inv = peer.invite;
  if (!inv || !pubs.includes(inv.pub)) return NONE;
  if (inv.expires !== null && inv.expires <= now) return NONE;
  let role: "view" | "edit" = inv.role;
  let perms: Perm[] = inv.perms;
  for (const g of grants) {
    if (g.t === "revoke" && g.linkId === inv.linkId) return NONE;
    if (g.t === "remove" && g.guest === peer.guest) return NONE;
    if (g.t === "role" && g.guest === peer.guest) [role, perms] = [g.role, g.perms];
  }
  return { role, perms: new Set(role === "edit" ? perms : []), until: inv.expires };
}

/** Yjs client id -> guest id, from `client` grants. Clients not listed are members. */
export function authorOf(grants: Grant[]): Map<number, string> {
  const m = new Map<number, string>();
  for (const g of grants) if (g.t === "client") m.set(g.client, g.guest);
  return m;
}
