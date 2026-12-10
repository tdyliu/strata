/** Holds other devices' edits while the pen is down, so remote ink never lands mid-stroke. */
export class RemoteInbox {
  private held: [string, Uint8Array, string][] = [];

  constructor(
    private apply: (path: string, update: Uint8Array, device: string) => void,
    private busy: () => boolean,
  ) {}

  receive(path: string, update: Uint8Array, device: string) {
    this.held.push([path, update, device]);
    this.flush();
  }

  /** Call on pen-up: applies everything held, in arrival order. */
  flush() {
    if (this.busy() || !this.held.length) return;
    const all = this.held;
    this.held = [];
    for (const [p, u, d] of all) this.apply(p, u, d);
  }
}
