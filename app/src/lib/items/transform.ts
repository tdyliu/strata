/** Selected objects under a lasso transform. */
import type { Item, TextItem } from "../doc/items";
import { applyToItem, uniformScale, type Affine } from "../ink/select";
import { kindOf, shownSize } from "./kinds";

/** Patches that move, turn and size objects by `m`; a text box's type scales with it. */
export function itemEdits(items: Item[], m: Affine): { id: string; patch: Partial<Item> }[] {
  const k = uniformScale(m);
  return items.map((it) => {
    const [w, h] = shownSize(it);
    const g = applyToItem(m, { x: it.x, y: it.y, w, h, rot: it.rot });
    // A folded sticky only moves: its stored size is the open size.
    const patch: Partial<Item> = it.kind === "sticky" && (w !== it.w || h !== it.h) ? { x: g.x, y: g.y, rot: g.rot } : g;
    if (it.kind === "text") (patch as Partial<TextItem>).style = { ...(it as TextItem).style, size: (it as TextItem).style.size * k };
    return { id: it.id, patch };
  });
}

/** "Edit text" is offered for one text box or sticky, alone. */
export function canEditText(strokeIds: string[], items: Item[]): boolean {
  return strokeIds.length === 0 && items.length === 1 && kindOf(items[0]).editable;
}
