import { describe, expect, it } from "vitest";
import { FRAME, Unframer, frames } from "./rtc";

describe("data channel framing", () => {
  it("sends a small message as one frame", () => {
    const f = frames(new Uint8Array([1, 2, 3]));
    expect(f).toHaveLength(1);
    expect(new Unframer().push(f[0])).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("splits a large message and joins it back", () => {
    const big = crypto.getRandomValues(new Uint8Array(FRAME * 2 + 100));
    const f = frames(big);
    expect(f.length).toBe(3);
    expect(f.every((x) => x.length <= FRAME + 1)).toBe(true);
    const u = new Unframer();
    expect(u.push(f[0])).toBeNull();
    expect(u.push(f[1])).toBeNull();
    expect(u.push(f[2])).toEqual(big);
  });

  it("drops a message that grows past the limit", () => {
    const u = new Unframer(3 * FRAME);
    const part = new Uint8Array(FRAME + 1);
    part[0] = 1; // MORE
    for (let i = 0; i < 4; i++) expect(u.push(part)).toBeNull();
    const last = new Uint8Array(2);
    last[0] = 2; // LAST
    expect(u.push(last)).toBeNull();
    const whole = new Uint8Array(3);
    expect(u.push(whole)).toEqual(new Uint8Array(2));
  });
});
