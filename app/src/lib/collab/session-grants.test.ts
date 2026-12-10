import { describe, expect, it, vi } from "vitest";
import { NoteDoc } from "../doc/note";
import { referencedAssets } from "../items/intake";
import { pair, until } from "./fake";
import * as grants from "./grants";
import type { ShareKey } from "../doc/manifest";
import { makeGuestKey, makeShareKey, PERMS, readInvite, signInvite } from "./keys";
import { Session, type SessionHost } from "./session";

vi.mock("./grants", async (orig) => {
  const m = await orig<typeof import("./grants")>();
  return { ...m, readGrants: vi.fn(m.readGrants) };
});

function make(me: SessionHost["me"], doc = NoteDoc.create()) {
  const events: string[] = [];
  const host: SessionHost = {
    doc,
    files: new Map(),
    busy: () => false,
    me,
    name: "x",
    color: "#123456",
    maxPeople: 12,
    assets: () => referencedAssets(host.doc),
    onAsset: () => {},
    onDenied: () => {},
    onSaved: () => {},
    onEnded: (r) => events.push(`ended ${r}`),
    reset(full) {
      host.doc = NoteDoc.load(full);
      return host.doc;
    },
    now: () => Date.now(),
  };
  return { s: new Session(host), events };
}

async function guest(key: ShareKey) {
  const token = await signInvite({ room: "r", linkId: "L1", role: "edit", perms: [...PERMS], expires: null, signaling: [], save: false }, key);
  return make({ invite: (await readInvite(token))!, inviteToken: token, guestKey: await makeGuestKey() });
}

describe("Session grants", () => {
  it("a slow, older grant read never overwrites a newer one", async () => {
    const k = await makeShareKey();
    const mdoc = NoteDoc.create();
    const m = make({ member: [k] }, mdoc);
    const g = await guest(k);
    const [a, b] = pair();
    m.s.addPeer(a, true);
    g.s.addPeer(b, false);
    await until(() => m.s.peers().length === 1 && !!m.s.peers()[0].guest);
    const gid = m.s.peers()[0].guest!;

    // The read started by the first grant finishes after the one started by the second.
    const real = (await vi.importActual<typeof import("./grants")>("./grants")).readGrants;
    let slowOne = true;
    vi.mocked(grants.readGrants).mockImplementation(async (doc, pubs) => {
      const slow = slowOne && doc === mdoc.ydoc;
      if (slow) slowOne = false;
      const r = await real(doc, pubs);
      if (slow) await new Promise((res) => setTimeout(res, 300));
      return r;
    });
    await m.s.grant({ t: "role", guest: gid, role: "view", perms: [] });
    await m.s.grant({ t: "role", guest: gid, role: "edit", perms: [...PERMS] });
    await new Promise((res) => setTimeout(res, 450)); // both reads have landed
    expect(m.s.peers()[0].access.role).toBe("edit");
  });
});
