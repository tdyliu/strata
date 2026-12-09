/** Sticky notes: page-level comments that fold to a small icon. */
import type { NoteDoc } from "../doc/note";
import { hitItem, readItem, type NewItem, type StickyItem, type TextStyle } from "../doc/items";
import { STICKY_COLORS, STICKY_ICON } from "./builtins";
import { shownSize } from "./kinds";

export { STICKY_COLORS, STICKY_ICON };

/** Size of a new sticky, world units. */
export const STICKY_SIZE = 200;

export function stickyHit(it: StickyItem, x: number, y: number): boolean {
  return hitItem(it, x, y, shownSize(it));
}

export function newSticky(x: number, y: number, color: string, style: TextStyle): NewItem {
  return { kind: "sticky", text: "", color, open: true, style, x, y, w: STICKY_SIZE, h: STICKY_SIZE, rot: 0, opacity: 1 };
}

/** Opens a folded sticky or folds an open one; one undo step. */
export function toggleSticky(doc: NoteDoc, page: number, id: string) {
  const m = doc.items(page).toArray().find((x) => x.get("id") === id);
  if (!m) return;
  doc.updateItems(page, [{ id, patch: { open: !(readItem(m) as StickyItem).open } }]);
}

/** A pointer that went down and up almost in place, quickly: a tap that opens or closes a sticky. */
export function isStickyTap(down: { x: number; y: number; t: number }, up: { x: number; y: number; t: number }): boolean {
  return Math.hypot(up.x - down.x, up.y - down.y) < 6 && up.t - down.t <= 300;
}
