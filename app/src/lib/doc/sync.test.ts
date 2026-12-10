import { describe, expect, it } from "vitest";
import { RemoteInbox } from "./remote";

describe("RemoteInbox", () => {
  it("applies at once while the pen is up", () => {
    const got: string[] = [];
    const inbox = new RemoteInbox((p) => got.push(p), () => false);
    inbox.receive("a", new Uint8Array([1]), "pc");
    expect(got).toEqual(["a"]);
  });

  it("remote update during pen-down waits for pen-up, in order", () => {
    const got: [string, number, string][] = [];
    let down = true;
    const inbox = new RemoteInbox((p, u, d) => got.push([p, u[0], d]), () => down);
    inbox.receive("a", new Uint8Array([1]), "pc");
    inbox.receive("a", new Uint8Array([2]), "tablet");
    inbox.flush(); // still down
    expect(got).toEqual([]);
    down = false;
    inbox.flush();
    expect(got).toEqual([["a", 1, "pc"], ["a", 2, "tablet"]]);
    inbox.flush();
    expect(got).toHaveLength(2);
  });
});
