/**
 * One Euro filter (Casiez, Roussel, Vogel 2012): a low-pass whose cutoff rises
 * with speed, so slow strokes are steadied and fast strokes barely lag.
 * Units: value in CSS px, time in ms.
 */
export class OneEuro {
  private x = 0;
  private dx = 0;
  private t = 0;
  private primed = false;

  constructor(
    readonly minCutoff = 2,
    readonly beta = 0.03,
    readonly dCutoff = 1,
  ) {}

  filter(value: number, tMs: number): number {
    if (!this.primed) {
      this.primed = true;
      this.x = value;
      this.t = tMs;
      return value;
    }
    const dt = Math.max((tMs - this.t) / 1000, 1e-3);
    this.t = tMs;
    this.dx += alpha(this.dCutoff, dt) * ((value - this.x) / dt - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  clone(): OneEuro {
    return Object.assign(new OneEuro(this.minCutoff, this.beta, this.dCutoff), this);
  }
}

function alpha(cutoff: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}
