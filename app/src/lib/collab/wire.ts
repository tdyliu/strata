/** Messages between peers on a data channel: a varuint tag, then the fields in order (lib0 encoding). */
import * as dec from "lib0/decoding";
import * as enc from "lib0/encoding";

export type Msg =
  | { t: "hello"; v: number; challenge: Uint8Array }
  | { t: "auth"; member?: string; invite?: string; guestPub?: string; guestSig?: string; client: number; name: string; color: string }
  | { t: "sync1"; sv: Uint8Array }
  | { t: "sync2"; update: Uint8Array }
  | { t: "update"; update: Uint8Array }
  | { t: "aware"; update: Uint8Array }
  | { t: "need"; hash: string }
  | { t: "chunk"; hash: string; i: number; n: number; data: Uint8Array }
  | { t: "ack"; sv: Uint8Array; assets: string[] }
  | { t: "denied"; need: string }
  | { t: "bye"; reason: string }
  /** Asks the peer for a fresh hello, so this side can authenticate again (after a reset). */
  | { t: "again" };

const TAGS = ["hello", "auth", "sync1", "sync2", "update", "aware", "need", "chunk", "ack", "denied", "bye", "again"] as const;

const opt = (s: string) => (s === "" ? undefined : s);

export function encode(m: Msg): Uint8Array {
  const e = enc.createEncoder();
  enc.writeVarUint(e, TAGS.indexOf(m.t));
  switch (m.t) {
    case "hello":
      enc.writeVarUint(e, m.v);
      enc.writeVarUint8Array(e, m.challenge);
      break;
    case "auth":
      for (const s of [m.member, m.invite, m.guestPub, m.guestSig, m.name, m.color]) enc.writeVarString(e, s ?? "");
      enc.writeVarUint(e, m.client);
      break;
    case "sync1":
    case "ack":
      enc.writeVarUint8Array(e, m.sv);
      if (m.t === "ack") {
        enc.writeVarUint(e, m.assets.length);
        for (const a of m.assets) enc.writeVarString(e, a);
      }
      break;
    case "sync2":
    case "update":
    case "aware":
      enc.writeVarUint8Array(e, m.update);
      break;
    case "need":
      enc.writeVarString(e, m.hash);
      break;
    case "chunk":
      enc.writeVarString(e, m.hash);
      enc.writeVarUint(e, m.i);
      enc.writeVarUint(e, m.n);
      enc.writeVarUint8Array(e, m.data);
      break;
    case "denied":
      enc.writeVarString(e, m.need);
      break;
    case "bye":
      enc.writeVarString(e, m.reason);
      break;
    case "again":
      break;
  }
  return enc.toUint8Array(e);
}

export function decode(b: Uint8Array): Msg | null {
  try {
    const d = dec.createDecoder(b);
    const t = TAGS[dec.readVarUint(d)];
    let m: Msg;
    switch (t) {
      case "hello":
        m = { t, v: dec.readVarUint(d), challenge: dec.readVarUint8Array(d) };
        break;
      case "auth": {
        const [member, invite, guestPub, guestSig, name, color] = Array.from({ length: 6 }, () => dec.readVarString(d));
        m = { t, member: opt(member), invite: opt(invite), guestPub: opt(guestPub), guestSig: opt(guestSig), name, color, client: dec.readVarUint(d) };
        for (const k of ["member", "invite", "guestPub", "guestSig"] as const) if (m[k] === undefined) delete m[k];
        break;
      }
      case "sync1":
        m = { t, sv: dec.readVarUint8Array(d) };
        break;
      case "ack": {
        const sv = dec.readVarUint8Array(d);
        const n = dec.readVarUint(d);
        m = { t, sv, assets: Array.from({ length: n }, () => dec.readVarString(d)) };
        break;
      }
      case "sync2":
      case "update":
      case "aware":
        m = { t, update: dec.readVarUint8Array(d) };
        break;
      case "need":
        m = { t, hash: dec.readVarString(d) };
        break;
      case "chunk":
        m = { t, hash: dec.readVarString(d), i: dec.readVarUint(d), n: dec.readVarUint(d), data: dec.readVarUint8Array(d) };
        break;
      case "denied":
        m = { t, need: dec.readVarString(d) };
        break;
      case "bye":
        m = { t, reason: dec.readVarString(d) };
        break;
      case "again":
        m = { t };
        break;
      default:
        return null;
    }
    return dec.hasContent(d) ? null : m;
  } catch {
    return null;
  }
}
