import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { accessOf, addGrant, authorOf, liveKeys, readGrants, type Grant } from "./grants";
import { makeShareKey, PERMS, type Invite } from "./keys";

const now = 1_000_000;
const invite = (o: Partial<Invite> = {}): Invite => ({
  room: "r",
  pub: "P",
  linkId: "L1",
  role: "edit",
  perms: ["ink"],
  expires: null,
  signaling: [],
  save: false,
  ...o,
});

describe("grants", () => {
  it("ignores a forged grant", async () => {
    const k = await makeShareKey();
    const doc = new Y.Doc();
    await addGrant(doc, { t: "revoke", linkId: "L1" }, k);
    const grants = doc.getArray<{ g: Grant; at: number; sig: string }>("collab:grants");
    grants.push([{ g: { t: "remove", guest: "g1" }, at: 5, sig: "AAAA" }]);
    expect(await readGrants(doc, [k.pub])).toEqual([{ t: "revoke", linkId: "L1" }]);
  });

  it("keeps both members' grants when each adds the first grant before they sync", async () => {
    const k = await makeShareKey();
    const a = new Y.Doc();
    const b = new Y.Doc();
    await addGrant(a, { t: "client", client: 1, guest: "g" }, k);
    await addGrant(b, { t: "revoke", linkId: "L1" }, k);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    for (const d of [a, b]) expect((await readGrants(d, [k.pub])).map((g) => g.t).sort()).toEqual(["client", "revoke"]);
  });

  it("reads grants signed by any trusted key", async () => {
    const a = await makeShareKey();
    const b = await makeShareKey();
    const doc = new Y.Doc();
    await addGrant(doc, { t: "remove", guest: "x" }, a);
    await addGrant(doc, { t: "remove", guest: "y" }, b);
    expect(await readGrants(doc, [a.pub, b.pub])).toHaveLength(2);
    expect(await readGrants(doc, [a.pub])).toHaveLength(1);
  });

  it("authorOf maps client ids to guests", () => {
    expect(authorOf([{ t: "client", client: 7, guest: "g1" }, { t: "revoke", linkId: "x" }])).toEqual(new Map([[7, "g1"]]));
  });
});

describe("accessOf", () => {
  const pubs = ["P"];

  it("a member has every permission", () => {
    const a = accessOf({ member: true }, [], now, pubs);
    expect(a.role).toBe("member");
    expect([...a.perms].sort()).toEqual([...PERMS].sort());
  });

  it("an edit guest gets its invite's perms and expiry", () => {
    const a = accessOf({ member: false, invite: invite({ expires: now + 10 }), guest: "g1" }, [], now, pubs);
    expect(a).toEqual({ role: "edit", perms: new Set(["ink"]), until: now + 10 });
  });

  it("a revoked link gives none", () => {
    expect(accessOf({ member: false, invite: invite(), guest: "g1" }, [{ t: "revoke", linkId: "L1" }], now, pubs).role).toBe("none");
  });

  it("a role grant overrides the invite", () => {
    const a = accessOf({ member: false, invite: invite(), guest: "g1" }, [{ t: "role", guest: "g1", role: "view", perms: [] }], now, pubs);
    expect(a.role).toBe("view");
    const b = accessOf({ member: false, invite: invite({ role: "view" }), guest: "g1" }, [{ t: "role", guest: "g1", role: "edit", perms: ["text", "pages"] }], now, pubs);
    expect(b).toMatchObject({ role: "edit", perms: new Set(["text", "pages"]) });
  });

  it("remove gives none", () => {
    expect(accessOf({ member: false, invite: invite(), guest: "g1" }, [{ t: "remove", guest: "g1" }], now, pubs).role).toBe("none");
  });

  it("an expired invite gives none", () => {
    expect(accessOf({ member: false, invite: invite({ expires: now - 1 }), guest: "g1" }, [], now, pubs).role).toBe("none");
  });

  it("an invite from a key that is no longer trusted gives none", () => {
    expect(accessOf({ member: false, invite: invite({ pub: "OLD" }), guest: "g1" }, [], now, pubs).role).toBe("none");
  });

  it("no invite and not a member gives none", () => {
    expect(accessOf({ member: false }, [], now, pubs).role).toBe("none");
  });

  it("after a reset only the key that signed the latest one stays live", async () => {
    const [k1, k2, k3] = [await makeShareKey(), await makeShareKey(), await makeShareKey()];
    const doc = new Y.Doc();
    expect(await liveKeys(doc, [k1, k2])).toEqual([k1, k2]);
    await addGrant(doc, { t: "reset" }, k2);
    expect(await liveKeys(doc, [k1, k2])).toEqual([k2]);
    await addGrant(doc, { t: "reset" }, k3);
    expect(await liveKeys(doc, [k1, k2, k3])).toEqual([k3]);
  });
});
