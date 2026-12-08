/** Rolling input→GPU-submit latency samples (ms). */
export class LatencyMeter {
  private buf: Float64Array;
  private n = 0;
  private i = 0;

  constructor(size = 600) {
    this.buf = new Float64Array(size);
  }

  add(ms: number) {
    this.buf[this.i] = ms;
    this.i = (this.i + 1) % this.buf.length;
    this.n = Math.min(this.n + 1, this.buf.length);
  }

  reset() {
    this.n = this.i = 0;
  }

  stats() {
    if (!this.n) return { n: 0, p50: 0, p95: 0, max: 0 };
    const s = Array.from(this.buf.subarray(0, this.n)).sort((a, b) => a - b);
    const q = (f: number) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
    return { n: this.n, p50: q(0.5), p95: q(0.95), max: s[s.length - 1] };
  }
}
