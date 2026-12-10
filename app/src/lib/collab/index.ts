/** Collaboration entry point, loaded only through `loadCollab()`. */
import { listTransports, registerTransport, type PeerSource } from "./registry";
import { rtcTransport } from "./rtc";
import { Session, type SessionHost } from "./session";

export { listTransports, registerTransport } from "./registry";
export { SignalClient } from "./signal";
export { Session, type PeerInfo, type SessionHost } from "./session";
export * from "./keys";
export * from "./grants";
export { CollabStore, Presence, makeCode, PERSON_COLORS, type CollabTab, type Cursor, type LinkInfo, type ShareOpts, type StoreDeps } from "./store.svelte";
export { GuestStore, allowedTools, savedName, type ToolId } from "./guest.svelte";

registerTransport(rtcTransport);

export interface Live {
  session: Session;
  close(): void;
}

/**
 * Starts a session and joins `room` through every transport, once per signaling group (for example the cloud
 * service, and this device's LAN server). A peer reached through two groups keeps its first channel.
 */
export async function startSession(h: SessionHost, room: string, groups: string[][]): Promise<Live> {
  const session = new Session(h);
  const me = crypto.randomUUID();
  const seen = new Set<string>();
  const sources: PeerSource[] = [];
  for (const t of listTransports()) {
    for (const urls of groups.filter((g) => g.length)) {
      const src = await t.connect(room, me, urls);
      src.onChannel((ch, initiator, remote) => {
        if (seen.has(remote)) return ch.close();
        seen.add(remote);
        ch.onClose(() => seen.delete(remote));
        session.addPeer(ch, initiator);
      });
      sources.push(src);
    }
  }
  return {
    session,
    close() {
      sources.forEach((s) => s.close());
      session.destroy();
    },
  };
}
