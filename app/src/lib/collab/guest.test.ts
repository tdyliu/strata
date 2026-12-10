import { describe, expect, it } from "vitest";
import { allowedTools, EDIT_TOOLS, GuestStore, type GuestDeps } from "./guest.svelte";
import { makeShareKey, signInvite, type Invite, type Perm } from "./keys";

const base: Omit<Invite, "pub"> = { room: "r1", linkId: "L", role: "edit", perms: ["ink"], expires: null, signaling: ["wss://sig/ws"], lan: "ws://10.0.0.2:8787/ws", save: false };

function deps(now = 1000) {
  const rooms: [string, string[][]][] = [];
  const d: GuestDeps = {
    now: () => now,
    start: async (_h, room, groups) => {
      rooms.push([room, groups]);
      return { session: { destroy() {}, awareness: null } as never, close() {} };
    },
  };
  return { d, rooms };
}

describe("allowedTools", () => {
  it("view hides every editing tool", () => {
    const t = allowedTools(new Set<Perm>(["ink", "text", "images", "pages", "others"]), "view");
    for (const id of EDIT_TOOLS) expect(t.has(id)).toBe(false);
  });

  it("with ink only, text, image and page tools are hidden", () => {
    const t = allowedTools(new Set<Perm>(["ink"]), "edit");
    expect(t.has("pen")).toBe(true);
    expect(t.has("eraser")).toBe(true);
    for (const id of ["text", "textbox", "sticky", "insert", "paste", "pages", "redact"] as const) expect(t.has(id)).toBe(false);
  });

  it("redaction needs others' work as well as ink", () => {
    expect(allowedTools(new Set<Perm>(["ink", "others"]), "edit").has("redact")).toBe(true);
  });
});

describe("GuestStore", () => {
  it("a tampered token is invalid and starts nothing", async () => {
    const { d, rooms } = deps();
    const tok = await signInvite(base, await makeShareKey());
    const [body, sig] = tok.split(".");
    const bad = `${body.slice(0, -2)}${body.at(-2) === "A" ? "B" : "A"}${body.at(-1)}.${sig}`;
    const g = new GuestStore(d);
    await g.start(bad, "Ann");
    expect(g.state).toBe("invalid");
    expect(rooms).toEqual([]);
  });

  it("an expired token is ended", async () => {
    const { d, rooms } = deps(10_000);
    const tok = await signInvite({ ...base, expires: 5_000 }, await makeShareKey());
    const g = new GuestStore(d);
    await g.start(tok, "Ann");
    expect(g.state).toBe("ended");
    expect(rooms).toEqual([]);
  });

  it("a good token waits for a member, through cloud and LAN signaling", async () => {
    const { d, rooms } = deps();
    const tok = await signInvite(base, await makeShareKey());
    const g = new GuestStore(d);
    await g.start(tok, "Ann");
    expect(g.state).toBe("waiting");
    expect(g.role).toBe("edit");
    expect([...g.perms]).toEqual(["ink"]);
    expect(rooms).toEqual([["r1", [["wss://sig/ws"], ["ws://10.0.0.2:8787/ws"]]]]);
  });
});
