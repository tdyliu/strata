import { describe, expect, it } from "vitest";
import { claimable, onClose, onMessage, type Sock, type Store } from "./room";

class FakeSock implements Sock {
  got: Record<string, unknown>[] = [];
  att: unknown = null;
  closed = false;
  send(s: string) {
    this.got.push(JSON.parse(s));
  }
  close() {
    this.closed = true;
  }
  serializeAttachment(v: unknown) {
    this.att = v;
  }
  deserializeAttachment() {
    return this.att;
  }
}

function room(n: number) {
  const socks = Array.from({ length: n }, () => new FakeSock());
  return { socks, all: () => socks.filter((s) => !s.closed) };
}

const codes = (): Store & { map: Map<string, unknown> } => {
  const map = new Map<string, unknown>();
  return { map, claim: async (k, v) => claimable(map.get(k) as never, v) && !!map.set(k, v), get: async (k) => map.get(k) as never, del: async (k) => void map.delete(k), list: async () => new Map(map) as never };
};

const env = {};

describe("worker room", () => {
  it("relays a signal between two sockets in the same room only", async () => {
    const { socks, all } = room(2);
    const [a, b] = socks;
    await onMessage(a, JSON.stringify({ t: "join", room: "r", peer: "a" }), all, codes(), env);
    await onMessage(b, JSON.stringify({ t: "join", room: "r", peer: "b" }), all, codes(), env);
    expect(b.got[0]).toEqual({ t: "peers", ids: ["a"] });
    expect(a.got).toContainEqual({ t: "joined", id: "b" });
    await onMessage(b, JSON.stringify({ t: "signal", to: "a", data: 1 }), all, codes(), env);
    expect(a.got).toContainEqual({ t: "signal", from: "b", data: 1 });
  });

  it("a different room's sockets are not visible (each room is its own object)", async () => {
    const r1 = room(1);
    const r2 = room(1);
    await onMessage(r1.socks[0], JSON.stringify({ t: "join", room: "x", peer: "a" }), r1.all, codes(), env);
    await onMessage(r2.socks[0], JSON.stringify({ t: "join", room: "y", peer: "b" }), r2.all, codes(), env);
    await onMessage(r2.socks[0], JSON.stringify({ t: "signal", to: "a", data: 1 }), r2.all, codes(), env);
    expect(r1.socks[0].got.some((m) => m.t === "signal")).toBe(false);
  });

  it("refuses the 17th socket with full", async () => {
    const { socks, all } = room(17);
    for (let i = 0; i < 16; i++) await onMessage(socks[i], JSON.stringify({ t: "join", room: "r", peer: `p${i}` }), all, codes(), env);
    await onMessage(socks[16], JSON.stringify({ t: "join", room: "r", peer: "late" }), all, codes(), env);
    expect(socks[16].got).toEqual([{ t: "full" }]);
    expect(socks[16].closed).toBe(true);
  });

  it("holds a code until its owner closes", async () => {
    const { socks, all } = room(2);
    const c = codes();
    const [o, g] = socks;
    await onMessage(o, JSON.stringify({ t: "join", room: "r", peer: "o" }), all, c, env);
    await onMessage(o, JSON.stringify({ t: "code-put", code: "ABCD2345", token: "tok" }), all, c, env);
    await onMessage(g, JSON.stringify({ t: "code-get", code: "ABCD2345" }), all, c, env);
    expect(g.got.at(-1)).toEqual({ t: "code", code: "ABCD2345", token: "tok" });
    o.closed = true;
    await onClose(o, all, c);
    expect(g.got).not.toContainEqual({ t: "left", id: "o" }); // g never joined

    await onMessage(g, JSON.stringify({ t: "code-get", code: "ABCD2345" }), all, c, env);
    expect(g.got.at(-1)).toEqual({ t: "code", code: "ABCD2345", token: null });
  });

  it("another socket cannot overwrite a live code", async () => {
    const { socks, all } = room(3);
    const c = codes();
    const [o, x, g] = socks;
    await onMessage(o, JSON.stringify({ t: "join", room: "r", peer: "o" }), all, c, env);
    await onMessage(x, JSON.stringify({ t: "join", room: "r", peer: "x" }), all, c, env);
    await onMessage(o, JSON.stringify({ t: "code-put", code: "ABCD2345", token: "tok" }), all, c, env);
    await onMessage(x, JSON.stringify({ t: "code-put", code: "ABCD2345", token: "evil" }), all, c, env);
    await onMessage(g, JSON.stringify({ t: "code-get", code: "ABCD2345" }), all, c, env);
    expect(g.got.at(-1)).toEqual({ t: "code", code: "ABCD2345", token: "tok" });
  });

  it("tells the others when a socket closes", async () => {
    const { socks, all } = room(2);
    const [a, b] = socks;
    await onMessage(a, JSON.stringify({ t: "join", room: "r", peer: "a" }), all, codes(), env);
    await onMessage(b, JSON.stringify({ t: "join", room: "r", peer: "b" }), all, codes(), env);
    a.closed = true;
    await onClose(a, all, codes());
    expect(b.got).toContainEqual({ t: "left", id: "a" });
  });

  it("answers turn with no servers when TURN isn't configured", async () => {
    const { socks, all } = room(1);
    await onMessage(socks[0], JSON.stringify({ t: "turn" }), all, codes(), env);
    expect(socks[0].got).toEqual([{ t: "turn", iceServers: [] }]);
  });
});
