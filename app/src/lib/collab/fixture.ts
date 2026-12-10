/**
 * Development and end-to-end builds only (`VITE_STRATA_FIXTURE=1`): `/join?fixture=edit&perms=ink,text` runs a guest against an in-page member over an in-memory
 * channel, so the guest shell can be tried (and end-to-end tested) with no signaling server or second device.
 */
import { NoteDoc } from "$lib/doc/note";
import { pair } from "./fake";
import type { GuestDeps } from "./guest.svelte";
import { makeShareKey, PERMS, signInvite, type Perm } from "./keys";
import { Session, type SessionHost } from "./session";

export const FIXTURE = import.meta.env.DEV || import.meta.env.VITE_STRATA_FIXTURE === "1";

export async function fixture(q: URLSearchParams): Promise<{ token: string; deps: GuestDeps } | null> {
  if (!FIXTURE) return null;
  const role = q.get("fixture") === "view" ? "view" : "edit";
  const perms = (q.get("perms")?.split(",") ?? [...PERMS]).filter((p): p is Perm => PERMS.includes(p as Perm));
  const key = await makeShareKey();
  const doc = NoteDoc.create();
  const host: SessionHost = {
    doc,
    files: new Map(),
    busy: () => false,
    me: { member: [key] },
    name: "Fixture host",
    color: "#2450A8",
    maxPeople: 16,
    assets: () => new Set(),
    onAsset: () => {},
    onDenied: () => {},
    onSaved: () => {},
    reset: () => doc,
    now: () => Date.now(),
  };
  const member = new Session(host);
  Object.assign(window, { __strataFixtureMember: { session: member, doc } });
  const token = await signInvite({ room: "fixture", linkId: "fixture", role, perms, expires: null, signaling: [], save: q.has("save") }, key);
  return {
    token,
    deps: {
      now: () => Date.now(),
      start: async (h) => {
        const guest = new Session(h);
        const [a, b] = pair();
        member.addPeer(a, true);
        guest.addPeer(b, false);
        return { session: guest, close: () => guest.destroy() };
      },
    },
  };
}
