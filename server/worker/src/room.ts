/**
 * Signaling logic for one room's Durable Object. Hibernation drops memory between events, so the room is rebuilt
 * from the live sockets' attachments on every message; invite codes live in a separate store.
 */
import { CODE_TTL, Room, parseClient, type ServerMsg } from "../../shared/protocol";

export interface Sock {
  send(s: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(v: unknown): void;
  deserializeAttachment(): unknown;
}

export interface Store {
  /** Stores `v` unless `claimable` refuses; must check and write atomically. */
  claim(k: string, v: Code): Promise<boolean>;
  get(k: string): Promise<Code | undefined>;
  del(k: string): Promise<void>;
  list(): Promise<Map<string, Code>>;
}

export interface Code {
  token: string;
  owner: string;
  at: number;
}

export interface TurnEnv {
  TURN_KEY_ID?: string;
  TURN_KEY_TOKEN?: string;
}

/** A code can be (re)written by its owner, or by anyone once it is missing or expired. */
export const claimable = (old: Code | undefined, v: Code) => !old || old.owner === v.owner || v.at - old.at > CODE_TTL;

type Att = { room: string; peer: string } | null;
const send = (s: Sock) => (m: ServerMsg) => s.send(JSON.stringify(m));

function rebuild(all: () => Sock[], except?: Sock): Room {
  const r = new Room();
  for (const s of all()) {
    const a = s.deserializeAttachment() as Att;
    if (a && s !== except) r.restore(a.peer, send(s));
  }
  return r;
}

export async function onMessage(ws: Sock, raw: string, all: () => Sock[], codes: Store, env: TurnEnv): Promise<void> {
  const m = parseClient(raw);
  if (!m) return;
  const me = ws.deserializeAttachment() as Att;
  switch (m.t) {
    case "join": {
      if (me) return;
      if (!rebuild(all, ws).join(m.peer, send(ws))) return ws.close(1008, "full");
      ws.serializeAttachment({ room: m.room, peer: m.peer });
      return;
    }
    case "signal":
      if (me) rebuild(all).relay(me.peer, m.to, m.data);
      return;
    case "code-put":
      if (me) await codes.claim(m.code, { token: m.token, owner: `${me.room}:${me.peer}`, at: Date.now() });
      return;
    case "code-get": {
      const c = await codes.get(m.code);
      const fresh = c && Date.now() - c.at <= CODE_TTL;
      return send(ws)({ t: "code", code: m.code, token: fresh ? c.token : null });
    }
    case "turn":
      return send(ws)({ t: "turn", iceServers: await turnServers(env) });
  }
}

export async function onClose(ws: Sock, all: () => Sock[], codes: Store): Promise<void> {
  const me = ws.deserializeAttachment() as Att;
  if (!me) return;
  const r = rebuild(all, ws);
  r.restore(me.peer, () => {});
  r.leave(me.peer); // announces "left" to the rest
  const owner = `${me.room}:${me.peer}`;
  for (const [k, c] of await codes.list()) if (c.owner === owner) await codes.del(k);
}

/** Cloudflare TURN credentials, or none when the Worker has no TURN key (TURN can cost money: it's opt-in). */
async function turnServers(env: TurnEnv) {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_TOKEN) return [];
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.TURN_KEY_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ ttl: 3600 }),
    });
    if (!r.ok) return [];
    const j = (await r.json()) as { iceServers?: unknown };
    const list = (Array.isArray(j.iceServers) ? j.iceServers : [j.iceServers]) as { urls: string | string[]; username?: string; credential?: string }[];
    // Browsers block port 53.
    return list.filter(Boolean).map((s) => ({ ...s, urls: [s.urls].flat().filter((u) => !/:53(\?|$)/.test(u)) }));
  } catch {
    return [];
  }
}
