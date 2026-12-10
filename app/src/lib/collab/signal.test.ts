import { describe, expect, it } from "vitest";
import { until } from "./fake";
import { SignalClient } from "./signal";

class FakeWS {
  static all: FakeWS[] = [];
  static refuse = new Set<string>();
  sent: string[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeWS.all.push(this);
    setTimeout(() => {
      if (FakeWS.refuse.has(url)) {
        this.onerror?.();
        this.onclose?.();
      } else {
        this.readyState = 1;
        this.onopen?.();
      }
    }, 0);
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    this.readyState = 3;
  }
  recv(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

describe("SignalClient", () => {
  it("falls back to the second URL when the first refuses, and joins there", async () => {
    FakeWS.all = [];
    FakeWS.refuse = new Set(["wss://down?room=room1"]);
    const s = new SignalClient(["wss://down", "wss://up"], FakeWS as never);
    s.join("room1", "me");
    await until(() => FakeWS.all.some((w) => w.url.startsWith("wss://up") && w.sent.length > 0));
    const up = FakeWS.all.find((w) => w.url.startsWith("wss://up"))!;
    expect(JSON.parse(up.sent[0])).toEqual({ t: "join", room: "room1", peer: "me" });
    s.close();
  });

  it("adds the room to the URL (the Worker routes by it), or lobby before a join", async () => {
    FakeWS.all = [];
    FakeWS.refuse = new Set();
    const s = new SignalClient(["wss://up/ws"], FakeWS as never);
    s.join("abc", "me");
    await until(() => FakeWS.all.length > 0);
    expect(FakeWS.all[0].url).toBe("wss://up/ws?room=abc");
    s.close();
    const t = new SignalClient(["wss://up/ws?x=1"], FakeWS as never);
    void t.getCode("ABCD2345", 10);
    await until(() => FakeWS.all.length > 1);
    expect(FakeWS.all[1].url).toBe("wss://up/ws?x=1&room=lobby");
    t.close();
  });

  it("emits peers, joined and signal events, and resolves codes", async () => {
    FakeWS.all = [];
    FakeWS.refuse = new Set();
    const s = new SignalClient(["wss://up"], FakeWS as never);
    const got: string[] = [];
    s.on("peers", (ids) => got.push(`peers ${ids}`));
    s.on("joined", (id) => got.push(`joined ${id}`));
    s.on("signal", (from, data) => got.push(`signal ${from} ${JSON.stringify(data)}`));
    s.join("r", "me");
    await until(() => FakeWS.all[0]?.readyState === 1);
    const w = FakeWS.all[0];
    w.recv({ t: "peers", ids: ["a"] });
    w.recv({ t: "joined", id: "b" });
    w.recv({ t: "signal", from: "a", data: { x: 1 } });
    expect(got).toEqual(["peers a", "joined b", 'signal a {"x":1}']);
    const code = s.getCode("ABCD2345");
    await until(() => w.sent.some((m) => m.includes("code-get")));
    w.recv({ t: "code", code: "ABCD2345", token: "tok" });
    expect(await code).toBe("tok");
    s.close();
  });
});
