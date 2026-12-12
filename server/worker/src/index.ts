/**
 * Strata signaling on Cloudflare Workers: `GET /ws?room=<id>` upgrades to a WebSocket handled by one Durable
 * Object per room (hibernating between messages). Invite codes live in a single `CodesDO`. Stores no notes.
 */
import { DurableObject } from "cloudflare:workers";
import { claimable, onClose, onMessage, type Code, type Sock, type Store, type TurnEnv } from "./room";

interface Env extends TurnEnv {
  ROOMS: DurableObjectNamespace<RoomDO>;
  CODES: DurableObjectNamespace<CodesDO>;
}

export class CodesDO extends DurableObject<Env> {
  /** Durable Objects run one call at a time, so this check-then-write is atomic. */
  async claim(k: string, v: Code) {
    if (!claimable(await this.ctx.storage.get<Code>(k), v)) return false;
    await this.ctx.storage.put(k, v);
    return true;
  }
  async get(k: string) {
    return this.ctx.storage.get<Code>(k);
  }
  async del(k: string) {
    await this.ctx.storage.delete(k);
  }
  async list() {
    return this.ctx.storage.list<Code>();
  }
}

export class RoomDO extends DurableObject<Env> {
  async fetch(): Promise<Response> {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  private codes(): Store {
    const s = this.env.CODES.get(this.env.CODES.idFromName("codes"));
    return { claim: (k, v) => s.claim(k, v), get: (k) => s.get(k), del: (k) => s.del(k), list: () => s.list() };
  }

  private all = () => this.ctx.getWebSockets() as unknown as Sock[];

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    if (typeof msg !== "string" || msg.length > 128 * 1024) return;
    await onMessage(ws as unknown as Sock, msg, this.all, this.codes(), this.env);
  }

  async webSocketClose(ws: WebSocket) {
    await onClose(ws as unknown as Sock, () => this.all().filter((s) => s !== (ws as unknown as Sock)), this.codes());
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname !== "/ws") return new Response("Strata signaling: ok\n");
    if (req.headers.get("upgrade") !== "websocket") return new Response("expected a WebSocket", { status: 426 });
    const room = url.searchParams.get("room") ?? "lobby";
    if (!/^[\w-]{1,64}$/.test(room)) return new Response("bad room", { status: 400 });
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req);
  },
} satisfies ExportedHandler<Env>;
