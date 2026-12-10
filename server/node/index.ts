/** Self-hosted Strata signaling server (same protocol as the Cloudflare Worker). Stores no notes. */
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { Codes, Room, parseClient, type ServerMsg } from "../shared/protocol.ts";

export interface Options {
  port: number;
  /** coturn with `use-auth-secret`: short-lived credentials from the shared secret. */
  turn?: { urls: string[]; secret: string };
}

const TURN_TTL_S = 3600;

/** coturn REST API credentials: username `<expiry>:strata`, password base64(HMAC-SHA1(secret, username)). */
export function turnCredentials(turn: NonNullable<Options["turn"]>, nowMs = Date.now()) {
  const username = `${Math.floor(nowMs / 1000) + TURN_TTL_S}:strata`;
  const credential = createHmac("sha1", turn.secret).update(username).digest("base64");
  return [{ urls: turn.urls, username, credential }];
}

export async function startServer(opts: Options): Promise<{ port: number; close(): Promise<void> }> {
  const rooms = new Map<string, Room>();
  const codes = new Codes();
  const http = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("Strata signaling: ok\n");
  });
  const wss = new WebSocketServer({ server: http, path: "/ws", maxPayload: 128 * 1024 });
  let nextId = 0;

  wss.on("connection", (ws: WebSocket) => {
    const owner = `s${nextId++}`;
    let joined: { room: string; peer: string } | null = null;
    const send = (m: ServerMsg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
    ws.on("message", (raw) => {
      const m = parseClient(String(raw));
      if (!m) return;
      switch (m.t) {
        case "join": {
          if (joined) return;
          let r = rooms.get(m.room);
          if (!r) rooms.set(m.room, (r = new Room()));
          if (r.join(m.peer, send)) joined = { room: m.room, peer: m.peer };
          else ws.close();
          return;
        }
        case "signal":
          if (joined) rooms.get(joined.room)?.relay(joined.peer, m.to, m.data);
          return;
        case "code-put":
          if (joined) codes.put(m.code, m.token, owner);
          return;
        case "code-get":
          return send({ t: "code", code: m.code, token: codes.get(m.code) });
        case "turn":
          return send({ t: "turn", iceServers: opts.turn ? turnCredentials(opts.turn) : [] });
      }
    });
    ws.on("close", () => {
      codes.dropOwner(owner);
      if (!joined) return;
      const r = rooms.get(joined.room);
      r?.leave(joined.peer);
      if (r && r.size === 0) rooms.delete(joined.room);
    });
  });

  await new Promise<void>((res) => http.listen(opts.port, res));
  return {
    port: (http.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((res) => {
        for (const c of wss.clients) c.terminate();
        wss.close();
        http.close(() => res());
      }),
  };
}
