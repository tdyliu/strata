/**
 * Sync for the web app: the loop around `SyncEngine`, answering the same commands and sending the same
 * events as the native service (`src-tauri/src/sync.rs`), so the rest of the app can't tell them apart.
 *
 * One window syncs at a time (a lock decides which); the others pass their commands to it.
 */
import { base } from "$app/paths";
import type { FileStatus, SyncConfig } from "../../doc/sync.svelte";
import { MICROSOFT_ID, SHARE_KEYS, shareKeysAdd, webStore } from "../../doc/io";
import { join } from "../fs";
import { beforeLeaving } from "../update.svelte";
import { failed, SyncState, type SyncProvider } from "./core";
import { SyncEngine, type ShareKeys, type SyncEvent } from "./engine";
import { finishSignIn, OneDrive, startSignIn, type SignIn } from "./onedrive";

const STATE = "/sync-state.json";
const CONFIG = "strata.sync";
const PENDING = "strata.syncSignIn";
/** How long a sign-in may take on Microsoft's page. */
const PENDING_MS = 30 * 60_000;
const OPEN_EVERY = 5_000;
const SWEEP_EVERY = 60_000;
/** Held for each open note, so the window that syncs leaves notes open in other windows alone. */
const OPEN_LOCK = "strata-open:";

/** Kept in localStorage. The sign-in lasts about a day; the account's id stays, so signing in again carries on. */
interface Saved {
  enabled: boolean;
  device: string;
  id: string;
  label: string;
  /** Empty once the sign-in has ended. */
  refresh: string;
}
const load = (): Saved => {
  try {
    return { enabled: false, device: "", id: "", label: "", refresh: "", ...JSON.parse(localStorage.getItem(CONFIG) ?? "{}") };
  } catch {
    return { enabled: false, device: "", id: "", label: "", refresh: "" };
  }
};
const store = (patch: Partial<Saved>) => localStorage.setItem(CONFIG, JSON.stringify({ ...load(), ...patch }));

type Listener = (payload: any) => void;
type Args = Record<string, any>;

class WebSync {
  private listeners = new Map<string, Listener[]>();
  private statuses: Record<string, FileStatus> = {};
  private engine: SyncEngine | null = null;
  private state = new SyncState();
  private leader = false;
  /** Work runs one piece at a time, as on the native sync thread. */
  private chain: Promise<unknown> = Promise.resolve();
  private channel = new BroadcastChannel("strata-sync");
  private closers = new Map<string, () => void>();
  private nextSweep = 0;
  private nextOpen = 0;
  private timer = 0;
  /** Files as this window's tabs hold them. */
  private open = new Map<string, Uint8Array | undefined>();
  private root = "/Strata";
  private ready: Promise<void>;

  constructor() {
    this.channel.onmessage = (e) => {
      const m = e.data as { cmd: string; args: Args } | { event: string; payload: unknown };
      if ("event" in m) this.hear(m.event, m.payload);
      else if (this.leader) void this.lead(m.cmd, m.args);
    };
    this.ready = this.begin();
  }

  private async begin() {
    this.root = (await webStore()).lib.root;
    await this.readState();
    // Answers at once whether this window syncs; if another does, this one waits to take over.
    await new Promise<void>((known) => {
      const hold = () => {
        void this.takeOver();
        known();
        return new Promise<never>(() => {});
      };
      void navigator.locks.request("strata-sync", { ifAvailable: true }, (lock) => {
        if (lock) return hold();
        known();
        void navigator.locks.request("strata-sync", hold);
      });
    });
  }
  private async takeOver() {
    this.leader = true;
    await this.readState();
    await this.reload();
    this.tick();
  }

  // ---- events ----

  on(event: string, f: Listener) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), f]);
  }
  private hear(event: string, payload: any) {
    if (event === "sync://status") this.statuses[payload.path] = payload.status;
    if (event === "sync://moved") delete this.statuses[payload[0]];
    if (event === "sync://statuses") this.statuses = payload;
    for (const f of this.listeners.get(event) ?? []) f(payload);
  }
  private send(event: string, payload: unknown = null) {
    this.hear(event, payload);
    // Ink for an open note goes only to the window that has it, which is this one.
    if (event !== "sync://remote") this.channel.postMessage({ event, payload });
  }
  private emit = (e: SyncEvent) => {
    const abs = (rel: string) => join(this.root, rel);
    switch (e.kind) {
      case "status":
        return this.send("sync://status", { path: abs(e.path), status: e.status });
      case "remote":
        return this.send("sync://remote", { path: abs(e.path), update: e.update, device: e.device });
      case "conflict":
        return this.send("sync://conflict");
      case "trashed":
        delete this.statuses[abs(e.path)];
        return this.send("sync://trashed");
      case "moved": {
        const pair = [abs(e.from), abs(e.to)] as const;
        if (e.meta) void webStore().then(({ lib }) => lib.movedBySync(...pair)).catch(() => {});
        return this.send("sync://moved", [...pair, e.title]);
      }
      default:
        this.send(`sync://${e.kind}`);
    }
  };

  // ---- the loop (one window) ----

  private async readState() {
    const { fs } = await webStore();
    this.state = await fs.read(STATE).then((b) => SyncState.parse(new TextDecoder().decode(b))).catch(() => new SyncState());
  }
  private saveState = async (s: SyncState) => {
    await (await webStore()).fs.write(STATE, new TextEncoder().encode(JSON.stringify(s)));
  };

  /** Keeps the sign-in Microsoft renews, unless the user has signed out or changed account meanwhile. */
  private provider({ refresh, id }: Saved): SyncProvider {
    return new OneDrive(MICROSOFT_ID, refresh, (r) => load().refresh && load().id === id && store({ refresh: r }));
  }

  /** Builds the engine when sync is on and signed in. */
  private async reload() {
    const c = load();
    const { fs, lib } = await webStore();
    this.engine = null;
    this.statuses = {};
    this.send("sync://statuses", {});
    if (c.enabled && c.refresh && MICROSOFT_ID) {
      this.state.useAccount(`onedrive ${c.id}`);
      await this.saveState(this.state);
      this.engine = new SyncEngine({
        fs,
        root: this.root,
        provider: this.provider(c),
        state: this.state,
        saveState: this.saveState,
        keys: {
          load: () => fs.read(SHARE_KEYS).then((b) => JSON.parse(new TextDecoder().decode(b)) as ShareKeys, () => ({})),
          add: async (more) => {
            for (const [id, keys] of Object.entries(more)) await shareKeysAdd(id, keys);
            return fs.read(SHARE_KEYS).then((b) => JSON.parse(new TextDecoder().decode(b)) as ShareKeys, () => ({}));
          },
        },
        device: deviceName(),
        trashLocal: (p) => lib.trash([p]),
        elsewhere: async (rel) => {
          const { held } = await navigator.locks.query();
          const mine = this.closers.has(join(this.root, rel));
          return !mine && !!held?.some((l) => l.name === OPEN_LOCK + join(this.root, rel));
        },
      });
      for (const [rel, state] of this.open) this.engine.open.set(rel, state);
    }
    this.nextSweep = 0;
  }

  private tick = () => {
    clearTimeout(this.timer);
    void this.queue(() => this.step()).finally(() => {
      const wait = Math.max(200, Math.min(this.nextSweep, this.nextOpen) - Date.now());
      this.timer = window.setTimeout(this.tick, wait);
    });
  };
  /** Runs after everything already asked for; a failure doesn't stop what follows. */
  private queue<T>(f: () => Promise<T>): Promise<T | void> {
    const run = this.chain.then(f);
    this.chain = run.catch(() => {});
    return run.catch((e) => console.warn("sync:", e));
  }

  private async step() {
    const now = Date.now();
    const sweeping = now >= this.nextSweep;
    if (!sweeping && now < this.nextOpen) return;
    this.nextOpen = now + OPEN_EVERY;
    if (sweeping) this.nextSweep = now + SWEEP_EVERY;
    const e = this.engine;
    // Nothing to do, or nobody looking: a hidden page only does the full sweeps.
    if (!e || (!sweeping && document.hidden)) {
      if (sweeping) this.send("sync://swept", null);
      return;
    }
    let changed = false;
    let error: unknown = null;
    try {
      if (sweeping)
        await e.sweep((ev) => {
          changed ||= !(ev.kind === "status" && ev.status.state === "syncing");
          this.emit(ev);
        });
      else await e.checkOpen(this.emit);
    } catch (x) {
      error = x;
      if (failed(x, "auth")) {
        // Ended: no more tries until the user signs in again.
        store({ refresh: "" });
        this.engine = null;
        this.statuses = {};
        this.send("sync://statuses", {});
        this.send("sync://scope");
        this.send("sync://ended");
      }
      // Offline: open notes wait for the next sweep too.
      this.nextOpen = this.nextSweep = Math.max(this.nextSweep, now + SWEEP_EVERY);
    }
    if (changed) this.send("sync://changed");
    if (sweeping) this.send("sync://swept", error ? (error instanceof Error ? error.message : String(error)) : null);
  }

  // ---- commands ----

  private rel = (abs: string): string | null => {
    const [p, r] = [join(abs), join(this.root)];
    return p === r ? "" : p.startsWith(r + "/") ? p.slice(r.length + 1) : null;
  };

  /** What the window that syncs does, for itself and for the others. */
  private async lead(cmd: string, a: Args) {
    const edit = async (f: (s: SyncState) => void) => {
      if (this.engine) await this.engine.edit(f);
      else {
        f(this.state);
        await this.saveState(this.state);
      }
      for (const p of Object.keys(this.statuses)) if (!this.state.isSynced(this.rel(p) ?? "")) delete this.statuses[p];
      this.send("sync://scope");
    };
    await this.queue(async () => {
      if (cmd === "reload") await this.reload();
      else if (cmd === "folder") await edit((s) => s.setFolder(a.rel, a.on));
      else if (cmd === "note") await edit((s) => s.setNote(a.rel, a.on));
      else if (cmd === "moved") await edit((s) => a.pairs.forEach(([x, y]: [string, string]) => s.moved(x, y)));
      else if (cmd === "saved" && this.state.isSynced(a.rel)) {
        this.state.enqueue({ op: "upload", path: a.rel });
        await this.saveState(this.state);
      }
    });
    this.nextSweep = 0;
    this.tick();
  }
  private async tell(cmd: string, args: Args = {}) {
    await this.ready;
    if (this.leader) return this.lead(cmd, args);
    this.channel.postMessage({ cmd, args });
  }

  private config(): SyncConfig {
    const c = load();
    return {
      service: "onedrive",
      accounts: c.refresh ? { onedrive: { id: c.id, label: c.label } } : {},
      url: "",
      user: "",
      base: "",
      device: deviceName(),
      enabled: c.enabled,
      offered: ["onedrive"],
    };
  }

  readonly commands: Record<string, (a: Args) => Promise<unknown>> = {
    device_label: async () => deviceName(),
    sync_config_get: async () => this.config(),
    sync_config_set: async ({ config }) => {
      store({ enabled: config.enabled, device: config.device.trim() });
      await this.tell("reload");
    },
    sync_test: async () => {
      const p = this.provider(load());
      await p.mkdirAll("");
      await p.list("");
    },
    /** Leaves for Microsoft's page; `resume` carries on when it comes back. */
    sync_sign_in: async () => {
      if (!(await beforeLeaving())) throw new Error("Sign-in cancelled."); // open notes are saved first, as before a reload
      const { url, signIn } = await startSignIn(MICROSOFT_ID, `${location.origin}${base}/`);
      localStorage.setItem(PENDING, JSON.stringify({ ...signIn, at: Date.now() }));
      location.assign(url);
      return new Promise<never>(() => {});
    },
    sync_sign_in_cancel: async () => localStorage.removeItem(PENDING),
    sync_sign_out: async () => {
      store({ refresh: "", label: "", enabled: false });
      await this.tell("reload");
      return this.config();
    },
    sync_set_folder: async ({ path, on }) => this.tell("folder", { rel: this.must(path), on }),
    sync_set_note: async ({ path, on }) => this.tell("note", { rel: this.must(path), on }),
    sync_moved: async ({ pairs }) => {
      const rels = (pairs as [string, string][]).map(([a, b]) => [this.rel(a), this.rel(b)]).filter(([a, b]) => a !== null && b !== null && a !== b);
      if (rels.length) await this.tell("moved", { pairs: rels });
    },
    sync_scope: async () => {
      await this.ready;
      if (!this.leader) await this.readState();
      const abs = (s: Set<string>) => [...s].map((r) => join(this.root, r));
      const c = load();
      return { enabled: c.enabled && !!c.refresh, folders: abs(this.state.folders), notes: abs(this.state.notes), off: abs(this.state.off) };
    },
    sync_status: async () => ({ ...this.statuses }),
    sync_now: async () => this.tell("now"),
    sync_saved: async ({ path }) => {
      await this.ready;
      const rel = this.rel(path);
      if (rel !== null) await this.tell("saved", { rel });
    },
    sync_set_open: async ({ path, open, state }) => {
      await this.ready;
      const rel = this.rel(path);
      if (rel === null) return;
      if (open) {
        const have = state ?? this.open.get(rel);
        this.open.set(rel, have);
        if (!this.closers.has(path)) {
          const closed = new Promise<void>((done) => this.closers.set(path, done));
          void navigator.locks.request(OPEN_LOCK + path, { mode: "shared" }, () => closed);
        }
        await this.engine?.opened(rel, have, this.emit);
      } else {
        this.open.delete(rel);
        this.engine?.open.delete(rel);
        this.closers.get(path)?.();
        this.closers.delete(path);
      }
    },
  };
  private must(path: string) {
    const rel = this.rel(path);
    if (rel === null) throw new Error("That isn't in the notes folder.");
    return rel;
  }

  /** Sync is on, but the sign-in ran out. */
  get ended() {
    const c = load();
    return c.enabled && !c.refresh;
  }

  /** Finishes a sign-in Microsoft's page just sent back to this address. Null if there's none. */
  async resume(): Promise<{ config?: SyncConfig; error?: string } | null> {
    const q = new URLSearchParams(location.hash.slice(1));
    if (!q.has("state") || !(q.has("code") || q.has("error"))) return null;
    history.replaceState(history.state, "", location.pathname + location.search);
    const raw = localStorage.getItem(PENDING);
    localStorage.removeItem(PENDING);
    try {
      const pending = JSON.parse(raw ?? "null") as (SignIn & { at: number }) | null;
      if (!pending || Date.now() - pending.at > PENDING_MS) throw new Error("That sign-in is no longer waiting. Try again.");
      let refresh = await finishSignIn(MICROSOFT_ID, pending, q);
      const p = new OneDrive(MICROSOFT_ID, refresh, (r) => (refresh = r));
      await p.mkdirAll("");
      const [id, label] = [await p.accountId(), await p.account()];
      store({ refresh, id, label, enabled: true });
      await this.tell("reload");
      return { config: this.config() };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }
}

/** The name on revisions and conflict copies made here. */
function deviceName(): string {
  const d = load().device;
  if (d) return d;
  const ua = navigator.userAgent;
  // iPadOS calls itself a Mac; only it has a touch screen.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  return /iPhone/.test(ua) ? "iPhone" : "Web app";
}

export const webSync = new WebSync();
