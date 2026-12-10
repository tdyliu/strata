/**
 * Level of detail: how many stamps to step over when a stroke is only a few device pixels wide
 * on screen, where tip texture and grain can't show. 1 draws every stamp. Buildup brushes
 * (airbrush, watercolour) layer their dabs, so fewer dabs would lighten them: never thinned.
 */
export function lodStep(diameterPx: number, count: number, buildup: boolean): number {
  if (buildup || count < 8) return 1;
  if (diameterPx < 2) return 4;
  if (diameterPx < 4) return 2;
  return 1;
}
