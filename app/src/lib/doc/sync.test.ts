import { describe, expect, it, vi } from "vitest";
import { RemoteInbox } from "./remote";
import { folderStatus, syncStore, type FileStatus } from "./sync.svelte";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (real) => ({ ...(await real<object>()), invoke }));

describe("signing in", () => {
  it("keeps the result for a settings page opened later, and only the latest attempt's", async () => {
    const ends: { ok: (v: unknown) => void; fail: (e: unknown) => void }[] = [];
    invoke.mockImplementation(() => new Promise((ok, fail) => ends.push({ ok, fail })));
    const first = syncStore.signIn("onedrive");
    const second = syncStore.signIn("onedrive");
    ends[0].fail("Sign-in cancelled.");
    await first;
    expect([syncStore.signing, syncStore.signInResult]).toEqual(["onedrive", null]);
    ends[1].ok({ enabled: true });
    await second;
    expect(syncStore.signing).toBeNull();
    expect(syncStore.signInResult).toEqual({ service: "onedrive", config: { enabled: true } });
  });
});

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

describe("folderStatus", () => {
  const s = (state: string, message?: string) => (message ? { state, message } : { state }) as FileStatus;

  it("worst-wins aggregation: error > offline > queued > syncing > synced", () => {
    const st: Record<string, FileStatus> = {
      "/N/Work/a.strata": s("synced"),
      "/N/Work/b.pdf": s("syncing"),
      "/N/Work/Old/c.strata": s("error", "boom"), // a subfolder's file doesn't count
    };
    expect(folderStatus(st, "/N/Work")).toEqual(s("syncing"));
    st["/N/Work/d.pdf"] = s("offline");
    expect(folderStatus(st, "/N/Work")).toEqual(s("offline"));
    st["/N/Work/e.pdf"] = s("error", "full");
    expect(folderStatus(st, "/N/Work")).toEqual(s("error", "full"));
    expect(folderStatus(st, "/N/Work/Old")).toEqual(s("error", "boom"));
  });

  it("folder without synced files has no badge", () => {
    expect(folderStatus({ "/n/a.pdf": s("synced") }, "/n/Work")).toBeNull();
  });
});
