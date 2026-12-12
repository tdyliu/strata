/**
 * One Euro filter (Casiez, Roussel, Vogel 2012) on 2D points: a low-pass whose cutoff rises with
 * speed, so a resting pen is steadied and a moving one barely lags. Units: CSS px and ms.
 *
 * Both axes share one cutoff from the pen's overall speed. Filtering each axis on its own speed
 * flattened handwriting: on an "m" the vertical speed averages out to zero while the pen moves
 * sideways, so the humps were cut at the resting cutoff and kept about a fifth of their height.
 * The defaults keep ~85-90% of a small, fast hump at 120 Hz input.
 */
export class OneEuro {
  private x = 0;
  private y = 0;
  private speed = 0;
  private t = 0;
  private primed = false;

  constructor(
    readonly minCutoff = 20,
    readonly beta = 0.2,
    readonly dCutoff = 4,
  ) {}

  filter(x: number, y: number, tMs: number): [number, number] {
    if (!this.primed) {
      this.primed = true;
      this.x = x;
      this.y = y;
      this.t = tMs;
      return [x, y];
    }
    const dt = Math.max((tMs - this.t) / 1000, 1e-3);
    this.t = tMs;
    this.speed += alpha(this.dCutoff, dt) * (Math.hypot(x - this.x, y - this.y) / dt - this.speed);
    const a = alpha(this.minCutoff + this.beta * this.speed, dt);
    this.x += a * (x - this.x);
    this.y += a * (y - this.y);
    return [this.x, this.y];
  }

  clone(): OneEuro {
    return Object.assign(new OneEuro(this.minCutoff, this.beta, this.dCutoff), this);
  }
}

function alpha(cutoff: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}
