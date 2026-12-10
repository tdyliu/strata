import { describe, expect, it } from "vitest";
import { checkMember, guestId, makeShareKey, proveMember, readInvite, roomOf, signInvite, signWith, verifyWith, type Invite } from "./keys";

const body: Omit<Invite, "pub"> = {
  room: "r1",
  linkId: "L1",
  role: "edit",
  perms: ["ink", "text"],
  expires: null,
  signaling: ["wss://s"],
  save: false,
};

async function sha(s: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("invites", () => {
  it("round-trips through signInvite and readInvite", async () => {
    const k = await makeShareKey();
    const inv = await readInvite(await signInvite(body, k));
    expect(inv).toEqual({ ...body, pub: k.pub });
  });

  it("rejects a token whose body was changed", async () => {
    const k = await makeShareKey();
    const t = await signInvite(body, k);
    const [b, s] = t.split(".");
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
    json.role = "edit";
    json.perms = ["ink", "text", "images", "pages", "others"];
    const forged = btoa(JSON.stringify(json)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(await readInvite(`${forged}.${s}`)).toBeNull();
  });

  it("rejects an invite signed by another key that claims the original pub", async () => {
    const real = await makeShareKey();
    const evil = await makeShareKey();
    const t = await signInvite(body, { pub: real.pub, priv: evil.priv });
    expect(await readInvite(t)).toBeNull();
  });

  it("rejects garbage", async () => {
    expect(await readInvite("nope")).toBeNull();
    expect(await readInvite("a.b")).toBeNull();
  });
});

describe("member proofs", () => {
  it("accepts a proof from either of two keys", async () => {
    const a = await makeShareKey();
    const b = await makeShareKey();
    const ch = crypto.getRandomValues(new Uint8Array(32));
    expect(await checkMember(ch, await proveMember(ch, b), [a.pub, b.pub])).toBe(true);
    expect(await checkMember(ch, await proveMember(ch, a), [a.pub, b.pub])).toBe(true);
  });

  it("rejects a proof over another challenge or from an unknown key", async () => {
    const a = await makeShareKey();
    const x = await makeShareKey();
    const ch = crypto.getRandomValues(new Uint8Array(32));
    const other = crypto.getRandomValues(new Uint8Array(32));
    expect(await checkMember(ch, await proveMember(other, a), [a.pub])).toBe(false);
    expect(await checkMember(ch, await proveMember(ch, x), [a.pub])).toBe(false);
  });
});

describe("ids", () => {
  it("roomOf is the first 32 hex of sha-256 of strata-room:<docId>", async () => {
    expect(await roomOf("abc")).toBe((await sha("strata-room:abc")).slice(0, 32));
  });

  it("guestId is 16 hex of sha-256 of the public key", async () => {
    const k = await makeShareKey();
    expect(await guestId(k.pub)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("signWith and verifyWith pair up", async () => {
    const k = await makeShareKey();
    const d = new TextEncoder().encode("hi");
    const sig = await signWith(k.priv, d);
    expect(await verifyWith(k.pub, d, sig)).toBe(true);
    expect(await verifyWith(k.pub, new TextEncoder().encode("ho"), sig)).toBe(false);
  });
});
