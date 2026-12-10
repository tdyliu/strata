import { describe, expect, it } from "vitest";
import { decode, encode, type Msg } from "./wire";

const b = (...n: number[]) => new Uint8Array(n);

const samples: Msg[] = [
  { t: "hello", v: 1, challenge: b(1, 2, 3) },
  { t: "auth", member: "proof", client: 42, name: "Ann", color: "#123456" },
  { t: "auth", invite: "tok", guestPub: "gp", guestSig: "gs", client: 7, name: "Bo", color: "#abcdef" },
  { t: "sync1", sv: b(4, 5) },
  { t: "sync2", update: b(6) },
  { t: "update", update: b(7, 8, 9) },
  { t: "aware", update: b(10) },
  { t: "need", hash: "f".repeat(64) },
  { t: "chunk", hash: "a".repeat(64), i: 2, n: 3, data: b(11, 12) },
  { t: "ack", sv: b(13), assets: ["x", "y"] },
  { t: "denied", need: "pages" },
  { t: "bye", reason: "removed" },
  { t: "again" },
];

describe("wire", () => {
  it("round-trips every message", () => {
    for (const m of samples) expect(decode(encode(m))).toEqual(m);
  });

  it("returns null for a truncated buffer", () => {
    const full = encode(samples[8]);
    expect(decode(full.slice(0, full.length - 3))).toBeNull();
  });

  it("returns null for an unknown tag", () => {
    expect(decode(b(250))).toBeNull();
    expect(decode(b())).toBeNull();
  });
});
