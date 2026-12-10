/** WebSocket client for the signaling service (protocol: server/shared/protocol.ts). Tries URLs in order, reconnects with backoff. */
import type { ClientMsg, ServerMsg } from "../../../../server/shared/protocol";

type Events = {
  peers: (ids: string[]) => void;
  joined: (id: string) => void;
  left: (id: string) => void;
  signal: (from: string, data: unknown) => void;
  full: () => void;
};

const STUN: RTCIceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }];

export class SignalClient {
  private ws: WebSocket | null = null;
  private i = 0;
  private backoff = 1000;
  private closed = false;
  private joinMsg: ClientMsg | null = null;
  private codes = new Map<string, string>();
  private handlers: { [K in keyof Events]: Events[K][] } = { peers: [], joined: [], left: [], signal: [], full: [] };
  private waiting: { code: Map<string, ((t: string | null) => void)[]>; turn: ((s: RTCIceServer[]) => void)[] } = { code: new Map(), turn: [] };
  private outbox: ClientMsg[] = [];

  constructor(
    private urls: string[],
    private WS: new (url: string) => WebSocket = WebSocket,
  ) {}

  on<K extends keyof Events>(ev: K, f: Events[K]) {
    this.handlers[ev].push(f);
  }

  join(room: string, peer: string) {
    this.joinMsg = { t: "join", room, peer };
    this.post(this.joinMsg, false);
  }

  private started = false;

  send(to: string, data: unknown) {
    this.post({ t: "signal", to, data });
  }

  putCode(code: string, token: string) {
    this.codes.set(code, token);
    this.post({ t: "code-put", code, token }, false);
  }

  getCode(code: string, ms = 5000): Promise<string | null> {
    return new Promise((res) => {
      const l = this.waiting.code.get(code) ?? [];
      l.push(res);
      this.waiting.code.set(code, l);
      this.post({ t: "code-get", code });
      setTimeout(() => res(null), ms);
    });
  }

  /** STUN plus the service's TURN credentials, or STUN alone if it doesn't answer. */
  iceServers(ms = 3000): Promise<RTCIceServer[]> {
    return new Promise((res) => {
      this.waiting.turn.push(res);
      this.post({ t: "turn" });
      setTimeout(() => res(STUN), ms);
    });
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }

  private post(m: ClientMsg, queue = true) {
    if (!this.started) {
      this.started = true;
      this.open();
    }
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
    else if (queue) this.outbox.push(m);
  }

  private open() {
    if (this.closed || !this.urls.length) return;
    // The Worker routes by room; servers that don't care ignore the query.
    const base = this.urls[this.i % this.urls.length];
    const room = this.joinMsg?.t === "join" ? this.joinMsg.room : "lobby";
    const url = `${base}${base.includes("?") ? "&" : "?"}room=${encodeURIComponent(room)}`;
    let opened = false;
    let ws: WebSocket;
    try {
      ws = new this.WS(url);
    } catch {
      return this.next(false);
    }
    this.ws = ws;
    ws.onopen = () => {
      opened = true;
      this.backoff = 1000;
      if (this.joinMsg) ws.send(JSON.stringify(this.joinMsg));
      for (const [code, token] of this.codes) ws.send(JSON.stringify({ t: "code-put", code, token }));
      for (const m of this.outbox.splice(0)) ws.send(JSON.stringify(m));
    };
    ws.onmessage = (e) => this.receive(String(e.data));
    ws.onclose = () => {
      if (this.ws === ws) this.next(opened);
    };
    ws.onerror = () => {};
  }

  private next(wasOpen: boolean) {
    if (this.closed) return;
    if (!wasOpen) this.i++;
    const tried = !wasOpen && this.i % this.urls.length !== 0;
    const delay = tried ? 0 : this.backoff;
    if (!tried) this.backoff = Math.min(30_000, this.backoff * 2);
    setTimeout(() => this.open(), delay);
  }

  private receive(raw: string) {
    let m: ServerMsg;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    switch (m.t) {
      case "peers":
        return this.handlers.peers.forEach((f) => f(m.ids));
      case "joined":
        return this.handlers.joined.forEach((f) => f(m.id));
      case "left":
        return this.handlers.left.forEach((f) => f(m.id));
      case "signal":
        return this.handlers.signal.forEach((f) => f(m.from, m.data));
      case "full":
        return this.handlers.full.forEach((f) => f());
      case "code": {
        const l = this.waiting.code.get(m.code) ?? [];
        this.waiting.code.delete(m.code);
        return l.forEach((f) => f(m.token));
      }
      case "turn":
        return this.waiting.turn.splice(0).forEach((f) => f([...STUN, ...(m.iceServers as RTCIceServer[])]));
    }
  }
}
