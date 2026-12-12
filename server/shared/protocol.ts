/**
 * Strata signaling protocol (JSON over WebSocket), shared by the Cloudflare Worker, the Node server and the app.
 * The service only introduces peers: it relays WebRTC offers, answers and ICE candidates, and holds invite codes
 * while their owner is online. It never sees notes.
 */

export type ClientMsg =
  | { t: "join"; room: string; peer: string }
  | { t: "signal"; to: string; data: unknown }
  | { t: "code-put"; code: string; token: string }
  | { t: "code-get"; code: string }
  | { t: "turn" };

export type ServerMsg =
  | { t: "peers"; ids: string[] }
  | { t: "joined"; id: string }
  | { t: "left"; id: string }
  | { t: "signal"; from: string; data: unknown }
  | { t: "code"; code: string; token: string | null }
  | { t: "turn"; iceServers: { urls: string | string[]; username?: string; credential?: string }[] }
  | { t: "full" };

/** Most sockets in one room (the app caps people lower, by default 12). */
export const ROOM_LIMIT = 16;
/** Longest a code is kept, even if its owner stays online. */
export const CODE_TTL = 24 * 3600_000;
/** Invite codes one connection may hold at once. */
export const MAX_CODES = 16;

export class Room {
  private peers = new Map<string, (m: ServerMsg) => void>();

  get size() {
    return this.peers.size;
  }

  join(peer: string, send: (m: ServerMsg) => void): boolean {
    if (!this.peers.has(peer) && this.peers.size >= ROOM_LIMIT) {
      send({ t: "full" });
      return false;
    }
    send({ t: "peers", ids: [...this.peers.keys()].filter((p) => p !== peer) });
    for (const [id, s] of this.peers) if (id !== peer) s({ t: "joined", id: peer });
    this.peers.set(peer, send);
    return true;
  }

  /** Adds a peer already in the room without announcing it (rebuilding a room from live sockets). */
  restore(peer: string, send: (m: ServerMsg) => void) {
    this.peers.set(peer, send);
  }

  leave(peer: string) {
    if (!this.peers.delete(peer)) return;
    for (const s of this.peers.values()) s({ t: "left", id: peer });
  }

  relay(from: string, to: string, data: unknown) {
    if (this.peers.has(from)) this.peers.get(to)?.({ t: "signal", from, data });
  }
}

export class Codes {
  private codes = new Map<string, { token: string; owner: string; at: number }>();

  /** Stores a code unless another owner holds it (and it is still fresh) or the owner is at MAX_CODES. */
  put(code: string, token: string, owner: string, now = Date.now()): boolean {
    const c = this.codes.get(code);
    if (c && c.owner !== owner && now - c.at <= CODE_TTL) return false;
    if (c?.owner !== owner) {
      let n = 0;
      for (const x of this.codes.values()) if (x.owner === owner) n++;
      if (n >= MAX_CODES) return false;
    }
    this.codes.set(code, { token, owner, at: now });
    return true;
  }

  get(code: string, now = Date.now()): string | null {
    const c = this.codes.get(code);
    if (!c) return null;
    if (now - c.at > CODE_TTL) {
      this.codes.delete(code);
      return null;
    }
    return c.token;
  }

  dropOwner(owner: string) {
    for (const [k, c] of this.codes) if (c.owner === owner) this.codes.delete(k);
  }
}

/** Parses a client message, or null if it isn't one. */
export function parseClient(raw: string): ClientMsg | null {
  try {
    const m = JSON.parse(raw) as ClientMsg;
    const str = (v: unknown, max = 256) => typeof v === "string" && v.length > 0 && v.length <= max;
    switch (m?.t) {
      case "join":
        return str(m.room, 64) && str(m.peer, 64) ? m : null;
      case "signal":
        return str(m.to, 64) && JSON.stringify(m.data ?? null).length < 64_000 ? m : null;
      case "code-put":
        return str(m.code, 16) && str(m.token, 4096) ? m : null;
      case "code-get":
        return str(m.code, 16) ? m : null;
      case "turn":
        return m;
      default:
        return null;
    }
  } catch {
    return null;
  }
}
