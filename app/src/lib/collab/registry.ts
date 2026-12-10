/** A reliable, ordered byte pipe to one peer (a WebRTC data channel, or an in-memory pair in tests). */
export interface Channel {
  send(b: Uint8Array): void;
  onMessage(f: (b: Uint8Array) => void): void;
  close(): void;
  onClose(f: () => void): void;
}

/** Channels to the other peers in a room, as they connect. */
export interface PeerSource {
  /** `remote` is the other peer's id in the room, so a host reached two ways keeps one channel. */
  onChannel(f: (ch: Channel, initiator: boolean, remote: string) => void): void;
  close(): void;
}

/** A way to reach peers (WebRTC built in); plugins can add others. */
export interface TransportDef {
  id: string;
  connect(room: string, peer: string, signalingUrls: string[]): Promise<PeerSource>;
}

const transports = new Map<string, TransportDef>();

/** Registers a transport (replacing one with the same id); returns its unregister. */
export function registerTransport(t: TransportDef): () => void {
  transports.set(t.id, t);
  return () => {
    if (transports.get(t.id) === t) transports.delete(t.id);
  };
}

export function listTransports(): TransportDef[] {
  return [...transports.values()];
}
