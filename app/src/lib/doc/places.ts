import type { View } from "$lib/ink/camera";

const KEY = "strata.places";

type Store = Pick<Storage, "getItem" | "setItem">;

const isView = (v: unknown): v is View =>
  !!v &&
  typeof v === "object" &&
  ["x", "y", "scale", "angle"].every((k) => Number.isFinite((v as Record<string, unknown>)[k])) &&
  (v as View).scale > 0;

let shared: Places | undefined;
/** The app's one Places, made on first use (tests have no localStorage at import time). */
export const places = () => (shared ??= new Places());

/** Where each recently open note was last viewed, so it reopens there. Kept on this device only. */
export class Places {
  private map: Map<string, View>;

  constructor(
    private store: Store = localStorage,
    private max = 200,
  ) {
    let raw: unknown = [];
    try {
      raw = JSON.parse(store.getItem(KEY) ?? "[]");
    } catch {}
    const ok = (e: unknown): e is [string, View] => Array.isArray(e) && typeof e[0] === "string" && isView(e[1]);
    this.map = new Map(Array.isArray(raw) ? raw.filter(ok) : []);
  }

  get(path: string): View | null {
    return this.map.get(path) ?? null;
  }

  set(path: string, view: View) {
    this.map.delete(path); // re-insert so the newest is last
    this.map.set(path, { x: view.x, y: view.y, scale: view.scale, angle: view.angle });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
    this.save();
  }

  /** Follows renames and moves made in the library. */
  remap(to: (path: string) => string) {
    this.map = new Map([...this.map].map(([p, v]) => [to(p), v]));
    this.save();
  }

  private save() {
    this.store.setItem(KEY, JSON.stringify([...this.map]));
  }
}
