/** In-memory channel pairs for tests: ordered, asynchronous, closable from either end. */
import type { Channel } from "./registry";

export function pair(): [Channel, Channel] {
  const make = () => ({ msg: [] as ((b: Uint8Array) => void)[], close: [] as (() => void)[], open: true });
  const a = make();
  const b = make();
  const side = (me: typeof a, other: typeof a): Channel => ({
    send(bytes) {
      if (!me.open) return;
      const copy = bytes.slice();
      setTimeout(() => other.open && other.msg.forEach((f) => f(copy)), 0);
    },
    onMessage: (f) => void me.msg.push(f),
    onClose: (f) => void me.close.push(f),
    close() {
      // Messages already sent still arrive, as on a real data channel.
      setTimeout(() => {
        for (const s of [me, other]) {
          if (!s.open) continue;
          s.open = false;
          s.close.forEach((f) => f());
        }
      }, 0);
    },
  });
  return [side(a, b), side(b, a)];
}

/** Resolves once `cond` holds, polling; rejects after `ms`. */
export async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting: ${cond.toString().slice(0, 120)}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}
