/**
 * WebRTC transport: one ordered data channel per peer pair, found through the signaling service. The peer with the
 * smaller id always makes the channel and the offer, so offers never collide.
 */
import type { Channel, PeerSource, TransportDef } from "./registry";
import { SignalClient } from "./signal";

/** Largest payload per data channel message; bigger messages are split. */
export const FRAME = 16 * 1024;
const WHOLE = 0;
const MORE = 1;
const LAST = 2;
const HIGH_WATER = 8 * 1024 * 1024;

export function frames(b: Uint8Array): Uint8Array[] {
  if (b.length <= FRAME) {
    const f = new Uint8Array(b.length + 1);
    f[0] = WHOLE;
    f.set(b, 1);
    return [f];
  }
  const out: Uint8Array[] = [];
  for (let o = 0; o < b.length; o += FRAME) {
    const part = b.subarray(o, o + FRAME);
    const f = new Uint8Array(part.length + 1);
    f[0] = o + FRAME >= b.length ? LAST : MORE;
    f.set(part, 1);
    out.push(f);
  }
  return out;
}

/** Messages over this are dropped (a peer could otherwise fill memory); assets travel in 16 KB chunks. */
const MAX_MESSAGE = 256 * 1024 * 1024;

export class Unframer {
  private parts: Uint8Array[] = [];
  private size = 0;
  private over = false;

  constructor(private max = MAX_MESSAGE) {}

  push(f: Uint8Array): Uint8Array | null {
    const body = f.subarray(1);
    if (f[0] === WHOLE) return body.slice();
    this.size += body.length;
    if (this.size > this.max) {
      this.over = true;
      this.parts = [];
    } else if (!this.over) this.parts.push(body.slice());
    if (f[0] !== LAST) return null;
    if (this.over) {
      this.over = false;
      this.size = 0;
      return null;
    }
    const all = new Uint8Array(this.parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of this.parts) {
      all.set(p, o);
      o += p.length;
    }
    this.parts = [];
    this.size = 0;
    return all;
  }
}

function channelOf(dc: RTCDataChannel): Channel {
  dc.binaryType = "arraybuffer";
  dc.bufferedAmountLowThreshold = 1024 * 1024;
  const un = new Unframer();
  const msg: ((b: Uint8Array) => void)[] = [];
  const closed: (() => void)[] = [];
  const queue: Uint8Array[] = [];
  const drain = () => {
    while (queue.length && dc.readyState === "open" && dc.bufferedAmount < HIGH_WATER) dc.send(queue.shift()! as Uint8Array<ArrayBuffer>);
  };
  dc.onbufferedamountlow = drain;
  dc.onmessage = (e) => {
    const whole = un.push(new Uint8Array(e.data as ArrayBuffer));
    if (whole) msg.forEach((f) => f(whole));
  };
  dc.onclose = () => closed.splice(0).forEach((f) => f());
  return {
    send(b) {
      queue.push(...frames(b));
      drain();
    },
    onMessage: (f) => void msg.push(f),
    onClose: (f) => void closed.push(f),
    close: () => dc.close(),
  };
}

type Sig = { sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit };

export const rtcTransport: TransportDef = {
  id: "webrtc",
  async connect(room, me, urls): Promise<PeerSource> {
    const sig = new SignalClient(urls);
    const ice = sig.iceServers();
    const pcs = new Map<string, Promise<RTCPeerConnection>>();
    const chains = new Map<string, Promise<void>>();
    let emit: (ch: Channel, initiator: boolean, remote: string) => void = () => {};
    let closed = false;

    const drop = (remote: string) => {
      const p = pcs.get(remote);
      pcs.delete(remote);
      void p?.then((pc) => pc.close());
    };

    const make = (remote: string): Promise<RTCPeerConnection> => {
      let p = pcs.get(remote);
      if (p) return p;
      p = (async () => {
        const pc = new RTCPeerConnection({ iceServers: await ice });
        const pending: RTCIceCandidateInit[] = [];
        (pc as unknown as { pendingIce: RTCIceCandidateInit[] }).pendingIce = pending;
        pc.onicecandidate = (e) => e.candidate && sig.send(remote, { ice: e.candidate.toJSON() } satisfies Sig);
        pc.onconnectionstatechange = () => {
          if (pc.connectionState !== "failed") return;
          drop(remote);
          // The offering side tries again (a new connection is an ICE restart in effect).
          if (!closed && me < remote) setTimeout(() => void make(remote), 2000);
        };
        const open = (dc: RTCDataChannel, initiator: boolean) => {
          const go = () => emit(channelOf(dc), initiator, remote);
          if (dc.readyState === "open") go();
          else dc.onopen = go;
        };
        if (me < remote) {
          open(pc.createDataChannel("strata", { ordered: true }), true);
          await pc.setLocalDescription(await pc.createOffer());
          sig.send(remote, { sdp: pc.localDescription!.toJSON() } satisfies Sig);
        } else pc.ondatachannel = (e) => open(e.channel, false);
        return pc;
      })();
      pcs.set(remote, p);
      return p;
    };

    const onSignal = async (from: string, data: Sig) => {
      if (!pcs.has(from) && !(data.sdp?.type === "offer")) return;
      if (data.sdp?.type === "offer") drop(from);
      const pc = await make(from);
      const pending = (pc as unknown as { pendingIce: RTCIceCandidateInit[] }).pendingIce;
      if (data.sdp) {
        await pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === "offer") {
          await pc.setLocalDescription(await pc.createAnswer());
          sig.send(from, { sdp: pc.localDescription!.toJSON() } satisfies Sig);
        }
        for (const c of pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      } else if (data.ice) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.ice).catch(() => {});
        else pending.push(data.ice);
      }
    };

    sig.on("peers", (ids) => ids.forEach((id) => me < id && void make(id)));
    sig.on("joined", (id) => me < id && void make(id));
    sig.on("left", drop);
    sig.on("signal", (from, data) => {
      const prev = chains.get(from) ?? Promise.resolve();
      chains.set(from, prev.then(() => onSignal(from, data as Sig)).catch(() => {}));
    });
    sig.join(room, me);
    return {
      onChannel: (f) => void (emit = f),
      close() {
        closed = true;
        sig.close();
        for (const id of [...pcs.keys()]) drop(id);
      },
    };
  },
};
