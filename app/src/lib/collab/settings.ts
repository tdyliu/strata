/** Collaboration preferences (phase 9). Kept apart from the collab module so reading them loads nothing else. */
export type CollabMode = "off" | "join" | "host";

export interface CollabPrefs {
  mode: CollabMode;
  /** Custom signaling URL; "" means the default service. */
  signaling: string;
  showCursors: boolean;
  /** Synced notes are live between this person's own devices without being shared. */
  ownDevices: boolean;
  /** People per session when this device hosts, 2 to 16. */
  maxPeople: number;
}

/** The hosted signaling Worker (set at deploy, Task 10). */
export const DEFAULT_SIGNALING = "wss://strata-signal.tliu-411-05.workers.dev/ws";

/** Where the browser guest page is served (GitHub Pages, Task 13). */
export const PAGES_BASE = "https://tdyliu.github.io/strata";

const KEY = "strata.collab";
/** Window event: the preferences changed, so open notes join or leave. */
export const COLLAB_PREFS = "strata-collab-prefs";
const DEFAULTS: CollabPrefs = { mode: "host", signaling: "", showCursors: true, ownDevices: true, maxPeople: 12 };

export function loadCollabPrefs(): CollabPrefs {
  let raw: Partial<CollabPrefs> = {};
  try {
    raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    /* corrupt: defaults */
  }
  return {
    mode: raw.mode === "off" || raw.mode === "join" || raw.mode === "host" ? raw.mode : DEFAULTS.mode,
    signaling: typeof raw.signaling === "string" ? raw.signaling : DEFAULTS.signaling,
    showCursors: typeof raw.showCursors === "boolean" ? raw.showCursors : DEFAULTS.showCursors,
    ownDevices: typeof raw.ownDevices === "boolean" ? raw.ownDevices : DEFAULTS.ownDevices,
    maxPeople: typeof raw.maxPeople === "number" ? Math.min(16, Math.max(2, Math.round(raw.maxPeople))) : DEFAULTS.maxPeople,
  };
}

export function saveCollabPrefs(p: CollabPrefs) {
  localStorage.setItem(KEY, JSON.stringify(p));
}

/** The signaling URLs to try, in order. */
export function signalingUrls(p: CollabPrefs): string[] {
  const own = p.signaling.trim();
  // Only a ws:// or wss:// address counts: a stray letter in the field shouldn't cut every link off.
  return /^wss?:\/\/[^/\s]+/i.test(own) ? [own] : [DEFAULT_SIGNALING];
}
