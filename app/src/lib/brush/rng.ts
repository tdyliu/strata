/** mulberry32 seeded by FNV-1a of a string. Cloneable, so a copy can run ahead without moving the original. */
export class Rng {
  private a: number;
  constructor(seed: string) {
    let h = 0x811c9dc5;
    for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
    this.a = h >>> 0;
  }
  /** Next value in [0, 1). */
  next(): number {
    this.a = (this.a + 0x6d2b79f5) | 0;
    let t = Math.imul(this.a ^ (this.a >>> 15), 1 | this.a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** Moves ahead n values in O(1): mulberry32's state only adds a constant per value. */
  skip(n: number): void {
    this.a = (this.a + Math.imul(n | 0, 0x6d2b79f5)) | 0;
  }
  clone(): Rng {
    return Object.assign(Object.create(Rng.prototype), this);
  }
}

/** Same seed, same sequence, values in [0, 1). */
export function rng(seed: string): () => number {
  const r = new Rng(seed);
  return () => r.next();
}
