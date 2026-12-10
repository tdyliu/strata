/** Share keys, signed invites and handshake proofs (ECDSA P-256, WebCrypto). Keys travel as base64url SPKI / PKCS#8. */
import type { ShareKey } from "$lib/doc/manifest";

export type Perm = "ink" | "text" | "images" | "pages" | "others";
export const PERMS: readonly Perm[] = ["ink", "text", "images", "pages", "others"];

export interface Invite {
  room: string;
  /** The note's public share key: what a guest trusts, never the copy in the Yjs doc. */
  pub: string;
  linkId: string;
  role: "view" | "edit";
  perms: Perm[];
  /** Unix ms, or null for never. */
  expires: number | null;
  signaling: string[];
  /** LAN signaling address of the device that made the link, if any. */
  lan?: string;
  /** Guests may save a copy. */
  save: boolean;
}

const ALG = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIG = { name: "ECDSA", hash: "SHA-256" } as const;
const enc = new TextEncoder();

export function b64u(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(s: string): Uint8Array {
  const t = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(t, (c) => c.charCodeAt(0));
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));

export async function makeShareKey(): Promise<ShareKey> {
  const k = await crypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
  return {
    pub: b64u(new Uint8Array(await crypto.subtle.exportKey("spki", k.publicKey))),
    priv: b64u(new Uint8Array(await crypto.subtle.exportKey("pkcs8", k.privateKey))),
  };
}

/** A guest device's own key pair (the caller persists it). */
export const makeGuestKey = makeShareKey;

export async function guestId(pub: string): Promise<string> {
  return hex(await sha256(unb64u(pub))).slice(0, 16);
}

export async function roomOf(docId: string): Promise<string> {
  return hex(await sha256(enc.encode(`strata-room:${docId}`))).slice(0, 32);
}

const privCache = new Map<string, Promise<CryptoKey>>();
const pubCache = new Map<string, Promise<CryptoKey>>();

function privKey(priv: string) {
  let k = privCache.get(priv);
  if (!k) privCache.set(priv, (k = crypto.subtle.importKey("pkcs8", unb64u(priv) as BufferSource, ALG, false, ["sign"])));
  return k;
}

function pubKey(pub: string) {
  let k = pubCache.get(pub);
  if (!k) pubCache.set(pub, (k = crypto.subtle.importKey("spki", unb64u(pub) as BufferSource, ALG, false, ["verify"])));
  return k;
}

export async function signWith(priv: string, data: Uint8Array): Promise<string> {
  return b64u(new Uint8Array(await crypto.subtle.sign(SIG, await privKey(priv), data as BufferSource)));
}

export async function verifyWith(pub: string, data: Uint8Array, sig: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify(SIG, await pubKey(pub), unb64u(sig) as BufferSource, data as BufferSource);
  } catch {
    return false;
  }
}

/** `<base64url JSON>.<base64url signature>`; the JSON includes the signer's pub. */
export async function signInvite(inv: Omit<Invite, "pub">, key: ShareKey): Promise<string> {
  const body = enc.encode(JSON.stringify({ ...inv, pub: key.pub }));
  return `${b64u(body)}.${await signWith(key.priv, body)}`;
}

function isInvite(v: unknown): v is Invite {
  const o = v as Invite;
  return (
    !!o &&
    typeof o.room === "string" &&
    typeof o.pub === "string" &&
    typeof o.linkId === "string" &&
    (o.role === "view" || o.role === "edit") &&
    Array.isArray(o.perms) &&
    o.perms.every((p) => PERMS.includes(p)) &&
    (o.expires === null || typeof o.expires === "number") &&
    Array.isArray(o.signaling) &&
    typeof o.save === "boolean"
  );
}

export async function readInvite(token: string): Promise<Invite | null> {
  try {
    const [b, s, extra] = token.split(".");
    if (!b || !s || extra !== undefined) return null;
    const body = unb64u(b);
    const inv: unknown = JSON.parse(new TextDecoder().decode(body));
    if (!isInvite(inv)) return null;
    return (await verifyWith(inv.pub, body, s)) ? inv : null;
  } catch {
    return null;
  }
}

export function proveMember(challenge: Uint8Array, key: { priv: string }): Promise<string> {
  return signWith(key.priv, challenge);
}

export async function checkMember(challenge: Uint8Array, proof: string, pubs: string[]): Promise<boolean> {
  for (const p of pubs) if (await verifyWith(p, challenge, proof)) return true;
  return false;
}
