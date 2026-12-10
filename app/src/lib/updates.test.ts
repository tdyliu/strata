import { describe, expect, it } from "vitest";
import { UPDATE_DEFAULTS, Updates, due, withUpdateDefaults, type UpdateApi, type UpdatePrefs } from "./updates.svelte";

const H = 3_600_000;
const NOW = 1_800_000_000_000;

function prefs(over: Partial<UpdatePrefs> = {}) {
  let p: UpdatePrefs = { ...UPDATE_DEFAULTS, ...over };
  return { get: () => p, set: (n: UpdatePrefs) => (p = n) };
}

function api(over: Partial<UpdateApi> = {}) {
  const calls: string[] = [];
  const a: UpdateApi = {
    check: async () => (calls.push("check"), { version: "0.8.0", notes: "", published: null, size: 10 }),
    download: async () => void calls.push("download"),
    install: async () => (calls.push("install"), false),
    metered: async () => false,
    ...over,
  };
  return { a, calls };
}

describe("due", () => {
  it("respects the interval", () => {
    expect(due({ ...UPDATE_DEFAULTS, lastCheck: NOW - 23 * H }, NOW)).toBe(false);
    expect(due({ ...UPDATE_DEFAULTS, lastCheck: NOW - 25 * H }, NOW)).toBe(true);
    expect(due({ ...UPDATE_DEFAULTS, every: "week", lastCheck: NOW - 6 * 24 * H }, NOW)).toBe(false);
    expect(due({ ...UPDATE_DEFAULTS, every: "month", lastCheck: NOW - 31 * 24 * H }, NOW)).toBe(true);
    expect(due({ ...UPDATE_DEFAULTS, mode: "off", lastCheck: 0 }, NOW)).toBe(false);
  });
});

describe("Updates", () => {
  it("successful check stores lastCheck", async () => {
    const p = prefs({ mode: "notify" });
    await new Updates(p, api().a).tick(NOW);
    expect(p.get().lastCheck).toBe(NOW);
  });

  it("finding nothing still stores lastCheck", async () => {
    const p = prefs();
    const u = new Updates(p, api({ check: async () => null }).a);
    await u.tick(NOW);
    expect(p.get().lastCheck).toBe(NOW);
    expect(u.state.kind).toBe("idle");
  });

  it("failed check keeps lastCheck", async () => {
    const p = prefs({ lastCheck: 5 });
    const u = new Updates(p, api({ check: async () => Promise.reject("offline") }).a);
    await u.tick(NOW);
    expect(p.get().lastCheck).toBe(5);
    expect(u.state).toEqual({ kind: "error", message: "offline" });
  });

  it("does not check before it is due", async () => {
    const { a, calls } = api();
    await new Updates(prefs({ lastCheck: NOW - H }), a).tick(NOW);
    expect(calls).toEqual([]);
  });

  it("auto downloads after finding", async () => {
    const { a, calls } = api();
    const u = new Updates(prefs(), a);
    await u.tick(NOW);
    expect(calls).toEqual(["check", "download"]);
    expect(u.state.kind).toBe("ready");
  });

  it("notify does not download", async () => {
    const { a, calls } = api();
    const u = new Updates(prefs({ mode: "notify" }), a);
    await u.tick(NOW);
    expect(calls).toEqual(["check"]);
    expect(u.state.kind).toBe("available");
  });

  it("check now works when updates are off", async () => {
    const { a, calls } = api();
    const u = new Updates(prefs({ mode: "off" }), a);
    await u.checkNow(NOW);
    expect(calls).toEqual(["check"]);
    expect(u.state.kind).toBe("available");
  });

  it("metered waits for wifi unless forced", async () => {
    const { a, calls } = api({ metered: async () => true });
    const u = new Updates(prefs(), a);
    await u.tick(NOW);
    expect(u.state.kind).toBe("waiting-wifi");
    expect(calls).toEqual(["check"]);
    await u.download(true);
    expect(u.state.kind).toBe("ready");
  });

  it("a waiting download retries on the next tick without checking again", async () => {
    let metered = true;
    const { a, calls } = api({ metered: async () => metered });
    const u = new Updates(prefs(), a);
    await u.tick(NOW);
    metered = false;
    await u.tick(NOW + H);
    expect(calls).toEqual(["check", "download"]);
    expect(u.state.kind).toBe("ready");
  });

  it("a failed download is an error", async () => {
    const u = new Updates(prefs(), api({ download: async () => Promise.reject("signature check failed") }).a);
    await u.tick(NOW);
    expect(u.state).toEqual({ kind: "error", message: "signature check failed" });
  });
});

describe("withUpdateDefaults", () => {
  it("old prefs get update defaults", () => {
    expect(withUpdateDefaults(undefined)).toEqual(UPDATE_DEFAULTS);
    expect(withUpdateDefaults({ mode: "off" })).toEqual({ ...UPDATE_DEFAULTS, mode: "off" });
  });
});

describe("install", () => {
  it("a failed install is an error, not a throw", async () => {
    const u = new Updates(prefs(), api({ install: async () => Promise.reject("installer failed") }).a);
    expect(await u.install()).toBe(false);
    expect(u.state).toEqual({ kind: "error", message: "installer failed" });
  });
});
