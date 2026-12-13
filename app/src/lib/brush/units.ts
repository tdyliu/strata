/** Brush sizes are page pixels at 96 per inch (an A4 page is 794 px wide). */
export const MM_PER_PX = 25.4 / 96;

/** Steps a size moves in, in mm: fine for pens, coarser for big brushes. */
const mmStep = (mm: number) => (mm < 1 ? 0.05 : mm < 5 ? 0.1 : mm < 20 ? 0.5 : 1);

/** `px` moved to the nearest round size in mm, kept inside `min`..`max` px. */
export function snapSize(px: number, min: number, max: number): number {
  const mm = px * MM_PER_PX;
  const step = mmStep(mm);
  const v = Math.round(mm / step) * step / MM_PER_PX;
  return Math.min(max, Math.max(min, v));
}

/** "0.40 mm", "2.5 mm", "12 mm". */
export function sizeLabel(px: number, unit = true): string {
  const mm = px * MM_PER_PX;
  const s = mm < 1 ? mm.toFixed(2) : mm < 10 ? mm.toFixed(1) : mm.toFixed(0);
  return unit ? `${s} mm` : s;
}
