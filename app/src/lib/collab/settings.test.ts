import { beforeEach, describe, expect, it } from "vitest";
import { loadCollabPrefs, saveCollabPrefs } from "./settings";
import { loadCollab } from "./load";

const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
});
beforeEach(() => store.clear());

describe("collab prefs", () => {
  it("defaults to join and host, cursors on, 12 people", () => {
    const p = loadCollabPrefs();
    expect(p).toMatchObject({ mode: "host", showCursors: true, maxPeople: 12 });
    expect(p.signaling).toBe("");
  });

  it("falls back to defaults on a corrupt stored value", () => {
    store.set("strata.collab", "{not json");
    expect(loadCollabPrefs().mode).toBe("host");
    store.set("strata.collab", JSON.stringify({ mode: "sideways", maxPeople: 99 }));
    expect(loadCollabPrefs()).toMatchObject({ mode: "host", maxPeople: 16 });
  });

  it("round-trips a saved value", () => {
    saveCollabPrefs({ mode: "join", signaling: "wss://x", showCursors: false, ownDevices: false, maxPeople: 4 });
    expect(loadCollabPrefs()).toEqual({ mode: "join", signaling: "wss://x", showCursors: false, ownDevices: false, maxPeople: 4 });
  });

  it("loadCollab resolves null when collaboration is off", async () => {
    saveCollabPrefs({ ...loadCollabPrefs(), mode: "off" });
    expect(await loadCollab()).toBeNull();
  });

  it("loadCollab loads the module when on", async () => {
    expect(await loadCollab()).not.toBeNull();
  });
});
