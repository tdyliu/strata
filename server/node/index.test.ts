import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startServer } from "./index";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
});

function client(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const got: Record<string, unknown>[] = [];
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  const ready = new Promise<void>((r) => ws.on("open", () => r()));
  return { ws, got, ready, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

async function until(cond: () => boolean) {
  const end = Date.now() + 3000;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("node signaling server", () => {
  it("relays a signal between two clients in one room", async () => {
    const s = await startServer({ port: 0 });
    open.push(s);
    const a = client(s.port);
    const b = client(s.port);
    await Promise.all([a.ready, b.ready]);
    a.send({ t: "join", room: "r", peer: "a" });
    await until(() => a.got.length > 0);
    b.send({ t: "join", room: "r", peer: "b" });
    await until(() => a.got.some((m) => m.t === "joined"));
    b.send({ t: "signal", to: "a", data: { sdp: "x" } });
    await until(() => a.got.some((m) => m.t === "signal"));
    expect(a.got).toContainEqual({ t: "signal", from: "b", data: { sdp: "x" } });
    a.ws.close();
    b.ws.close();
  });

  it("answers turn with coturn REST credentials", async () => {
    const s = await startServer({ port: 0, turn: { urls: ["turn:turn.example:3478"], secret: "shh" } });
    open.push(s);
    const a = client(s.port);
    await a.ready;
    a.send({ t: "turn" });
    await until(() => a.got.length > 0);
    const m = a.got[0] as { t: string; iceServers: { urls: string[]; username: string; credential: string }[] };
    expect(m.t).toBe("turn");
    expect(m.iceServers[0].urls).toEqual(["turn:turn.example:3478"]);
    expect(Number(m.iceServers[0].username.split(":")[0])).toBeGreaterThan(Date.now() / 1000);
    expect(m.iceServers[0].credential.length).toBeGreaterThan(10);
    a.ws.close();
  });

  it("holds an invite code while its owner is connected", async () => {
    const s = await startServer({ port: 0 });
    open.push(s);
    const owner = client(s.port);
    const guest = client(s.port);
    await Promise.all([owner.ready, guest.ready]);
    owner.send({ t: "join", room: "r", peer: "o" });
    owner.send({ t: "code-put", code: "ABCD2345", token: "tok" });
    await until(() => owner.got.length > 0);
    guest.send({ t: "code-get", code: "ABCD2345" });
    await until(() => guest.got.length > 0);
    expect(guest.got[0]).toEqual({ t: "code", code: "ABCD2345", token: "tok" });
    owner.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    guest.send({ t: "code-get", code: "ABCD2345" });
    await until(() => guest.got.length > 1);
    expect(guest.got[1]).toEqual({ t: "code", code: "ABCD2345", token: null });
    guest.ws.close();
  });
});
