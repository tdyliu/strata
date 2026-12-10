/**
 * In-app updates: when to check, and the state the pill and Settings show.
 * Rust picks the release (`update_check`), downloads it and installs it; this decides when.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type UpdatePrefs = {
  mode: "auto" | "notify" | "off";
  channel: "stable" | "beta";
  every: "day" | "week" | "month";
  /** Android: download on a metered network without asking. */
  mobileData: boolean;
  /** When the last check succeeded, ms since epoch. */
  lastCheck: number;
};

export const UPDATE_DEFAULTS: UpdatePrefs = { mode: "auto", channel: "stable", every: "day", mobileData: false, lastCheck: 0 };

const DAY = 86_400_000;
export const EVERY_MS: Record<UpdatePrefs["every"], number> = { day: DAY, week: 7 * DAY, month: 30 * DAY };
const TICK_MS = 3_600_000;

export type UpdateInfo = { version: string; notes: string; published: string | null; size: number };

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "available"; info: UpdateInfo }
  | { kind: "waiting-wifi"; info: UpdateInfo }
  | { kind: "downloading"; info: UpdateInfo; pct: number }
  | { kind: "ready"; info: UpdateInfo }
  | { kind: "error"; message: string };

export interface UpdateApi {
  check(channel: UpdatePrefs["channel"]): Promise<UpdateInfo | null>;
  download(): Promise<void>;
  /** True when Android needs the user to allow installs first. */
  install(): Promise<boolean>;
  metered(): Promise<boolean>;
}

/** Where the prefs live (the library store in the app). */
export interface PrefsPort {
  get(): UpdatePrefs;
  set(p: UpdatePrefs): void;
}

export function withUpdateDefaults(saved: Partial<UpdatePrefs> | undefined): UpdatePrefs {
  return { ...UPDATE_DEFAULTS, ...saved };
}

export function due(p: UpdatePrefs, now: number): boolean {
  return p.mode !== "off" && now - p.lastCheck >= EVERY_MS[p.every];
}

const nativeApi: UpdateApi = {
  check: (channel) => invoke<UpdateInfo | null>("update_check", { channel }),
  download: () => invoke("update_download"),
  install: () => invoke<boolean>("update_install"),
  metered: () => invoke<boolean>("update_metered"),
};

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

export class Updates {
  state: UpdateState = $state({ kind: "idle" });
  private info: UpdateInfo | null = null;

  constructor(
    private prefs: PrefsPort,
    private api: UpdateApi = nativeApi,
  ) {}

  /** The scheduler's step: retry a download waiting for Wi-Fi, else check if one is due. */
  async tick(now = Date.now()) {
    if (this.state.kind === "waiting-wifi") return this.download();
    if (!due(this.prefs.get(), now)) return;
    await this.check(now);
    if (this.state.kind === "available" && this.prefs.get().mode === "auto") await this.download();
  }

  /** The Settings button: checks whatever the mode, and never downloads on its own in notify/off. */
  async checkNow(now = Date.now()) {
    await this.check(now);
    if (this.state.kind === "available" && this.prefs.get().mode === "auto") await this.download();
  }

  private async check(now: number) {
    if (this.state.kind === "downloading" || this.state.kind === "ready") return;
    this.state = { kind: "checking" };
    try {
      const p = this.prefs.get();
      this.info = await this.api.check(p.channel);
      this.prefs.set({ ...this.prefs.get(), lastCheck: now });
      this.state = this.info ? { kind: "available", info: this.info } : { kind: "idle" };
    } catch (e) {
      this.state = { kind: "error", message: message(e) };
    }
  }

  /** `force` downloads on mobile data even when the setting says to wait. */
  async download(force = false) {
    const info = this.info;
    if (!info || this.state.kind === "downloading" || this.state.kind === "ready") return;
    if (!force && !this.prefs.get().mobileData && (await this.api.metered())) {
      this.state = { kind: "waiting-wifi", info };
      return;
    }
    this.state = { kind: "downloading", info, pct: 0 };
    try {
      await this.api.download();
      this.state = { kind: "ready", info };
    } catch (e) {
      this.state = { kind: "error", message: message(e) };
    }
  }

  progress(done: number, total: number | null) {
    if (this.state.kind === "downloading" && total) this.state = { ...this.state, pct: Math.min(100, Math.floor((done * 100) / total)) };
  }

  /** Desktop: installs and exits. Android: opens the system installer; true = allow installs first. */
  async install(): Promise<boolean> {
    try {
      return await this.api.install();
    } catch (e) {
      this.state = { kind: "error", message: message(e) };
      return false;
    }
  }

  /** Checks now (if due) and then hourly; returns the stop function. */
  start(): () => void {
    const timer = setInterval(() => void this.tick(), TICK_MS);
    const unlisten = listen<{ done: number; total: number | null }>("update://progress", (e) => this.progress(e.payload.done, e.payload.total));
    void this.tick();
    return () => {
      clearInterval(timer);
      void unlisten.then((f) => f());
    };
  }
}

let instance: Updates | null = $state(null);

/** The app's one update service, created on first use with the library's prefs. */
export function updatesFor(prefs: PrefsPort): Updates {
  return (instance ??= new Updates(prefs));
}

/** The service if the app has started it (reactive), for the pill and Settings. */
export function currentUpdates(): Updates | null {
  return instance;
}
