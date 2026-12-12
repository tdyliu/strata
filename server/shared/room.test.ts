import { describe, expect, it } from "vitest";
import { Codes, MAX_CODES, ROOM_LIMIT, Room, type ServerMsg } from "./protocol";

function sink() {
  const got: ServerMsg[] = [];
  return { got, send: (m: ServerMsg) => void got.push(m) };
}

describe("Room", () => {
  it("tells a newcomer who is there and the others that it joined", () => {
    const r = new Room();
    const a = sink();
    const b = sink();
    expect(r.join("a", a.send)).toBe(true);
    expect(r.join("b", b.send)).toBe(true);
    expect(b.got[0]).toEqual({ t: "peers", ids: ["a"] });
    expect(a.got).toContainEqual({ t: "joined", id: "b" });
  });

  it("relays only to the addressed peer in the room", () => {
    const r1 = new Room();
    const r2 = new Room();
    const a = sink();
    const b = sink();
    const c = sink();
    r1.join("a", a.send);
    r1.join("b", b.send);
    r2.join("c", c.send);
    r1.relay("a", "b", { sdp: 1 });
    r1.relay("a", "c", { sdp: 2 });
    expect(b.got).toContainEqual({ t: "signal", from: "a", data: { sdp: 1 } });
    expect(c.got.some((m) => m.t === "signal")).toBe(false);
  });

  it(`refuses socket ${ROOM_LIMIT + 1} with full`, () => {
    const r = new Room();
    for (let i = 0; i < ROOM_LIMIT; i++) expect(r.join(`p${i}`, sink().send)).toBe(true);
    const late = sink();
    expect(r.join("late", late.send)).toBe(false);
    expect(late.got).toEqual([{ t: "full" }]);
  });

  it("tells the others when a peer leaves", () => {
    const r = new Room();
    const a = sink();
    r.join("a", a.send);
    r.join("b", sink().send);
    r.leave("b");
    expect(a.got).toContainEqual({ t: "left", id: "b" });
    expect(r.size).toBe(1);
  });
});

describe("Codes", () => {
  it("stores a code until its owner leaves", () => {
    const c = new Codes();
    c.put("ABCD2345", "tok", "owner1", 0);
    expect(c.get("ABCD2345", 1)).toBe("tok");
    c.dropOwner("owner1");
    expect(c.get("ABCD2345", 2)).toBeNull();
  });

  it("forgets a code after 24 hours", () => {
    const c = new Codes();
    c.put("ABCD2345", "tok", "o", 0);
    expect(c.get("ABCD2345", 24 * 3600_000 + 1)).toBeNull();
  });

  it("refuses another owner's live code, allows its owner to refresh it", () => {
    const c = new Codes();
    expect(c.put("ABCD2345", "tok", "o", 0)).toBe(true);
    expect(c.put("ABCD2345", "evil", "x", 1)).toBe(false);
    expect(c.get("ABCD2345", 2)).toBe("tok");
    expect(c.put("ABCD2345", "tok2", "o", 3)).toBe(true);
    expect(c.put("ABCD2345", "late", "x", 3 + 24 * 3600_000 + 1)).toBe(true);
  });

  it("caps codes per owner", () => {
    const c = new Codes();
    for (let i = 0; i < MAX_CODES; i++) expect(c.put(`C${i}`, "t", "o")).toBe(true);
    expect(c.put("ONEMORE", "t", "o")).toBe(false);
    expect(c.put("C0", "t2", "o")).toBe(true);
  });
});
