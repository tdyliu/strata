import { listen as tauriListen } from "@tauri-apps/api/event";
import { canSync, native, syncCall as invoke, syncNow } from "./io";

/** Mirrors `strata_sync::FileStatus`. */
export type FileStatus =
  | { state: "synced" }
  | { state: "syncing" }
  | { state: "queued" }
  | { state: "offline" }
  | { state: "error"; message: string };

/** Mirrors `sync::SyncConfig`. */
export interface SyncConfig {
  service: SyncService;
  /** Signed-in cloud services. */
  accounts: Partial<Record<SyncService, { id: string; label: string }>>;
  url: string;
  user: string;
  base: string;
  device: string;
  enabled: boolean;
  hasPassword?: boolean;
  /** Cloud services this build can sign in to. */
  offered?: SyncService[];
}

type SignInResult = { service: SyncService; config?: SyncConfig; error?: string };

/** Keys of `strata_sync::registry()`. */
export type SyncService = "webdav" | "onedrive" | "gdrive";

const RANK: Record<FileStatus["state"], number> = { synced: 0, syncing: 1, queued: 2, offline: 3, error: 4 };

/** A folder's badge: the worst status of the files directly in it; null when none sync. */
export function folderStatus(statuses: Record<string, FileStatus>, folder: string): FileStatus | null {
  let worst: FileStatus | null = null;
  for (const [path, s] of Object.entries(statuses)) {
    const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
    if (path.slice(0, cut) !== folder) continue;
    if (!worst || RANK[s.state] > RANK[worst.state]) worst = s;
  }
  return worst;
}

class SyncStore {
  /** Absolute path -> status, for files in synced folders. */
  status: Record<string, FileStatus> = $state({});
  /** What syncs here (absolute paths). `folders` has the notes folder itself for loose notes; `notes`
   *  sync on their own; `off` are exceptions inside a synced folder. */
  scope: { enabled: boolean; folders: string[]; notes: string[]; off: string[] } = $state({ enabled: false, folders: [], notes: [], off: [] });

  async refreshScope() {
    if (!canSync) return;
    try {
      [this.scope, this.status] = await Promise.all([
        invoke<typeof this.scope>("sync_scope"),
        invoke<Record<string, FileStatus>>("sync_status"),
      ]);
    } catch {
      // Keeps what it knew.
    }
  }

  // The scope comes back with "sync://scope" once the change is made.
  setFolder = (path: string, on: boolean) => invoke<void>("sync_set_folder", { path, on });
  setNote = (path: string, on: boolean) => invoke<void>("sync_set_note", { path, on });
  noteSyncs = (path: string, folder: string) =>
    !this.scope.off.includes(path) && (this.scope.notes.includes(path) || this.scope.folders.includes(folder));

  /** A check the user asked for is running. */
  refreshing = $state(false);
  swept: ((error: string | null) => void) | null = null;

  /** Checks every synced file now. Resolves when done, with what went wrong if anything did. */
  async refresh(): Promise<string | null> {
    if (!canSync || this.refreshing) return null;
    this.refreshing = true;
    // A long first sync carries on by itself; the spinner needn't.
    const error = await new Promise<string | null>((done) => {
      this.swept = done;
      setTimeout(done, 60_000, null);
      void syncNow();
    });
    this.swept = null;
    this.refreshing = false;
    return error;
  }

  getConfig = () => invoke<SyncConfig>("sync_config_get");
  setConfig = (config: SyncConfig, password: string | null) => invoke<void>("sync_config_set", { config, password: password || null }).then(() => this.refreshScope());
  /** The sign-in in progress and how the last one ended. Kept here, not in the settings page, because
   *  the page may be closed and reopened while the user is away in the browser. */
  signing: SyncService | null = $state(null);
  signInResult: SignInResult | null = $state(null);
  private attempt = 0;

  /** Opens the browser and waits; starting another or cancelling ends this one. */
  async signIn(service: SyncService) {
    const mine = ++this.attempt;
    this.signing = service;
    this.signInResult = null;
    let result: SignInResult;
    try {
      result = { service, config: await invoke<SyncConfig>("sync_sign_in", { service }) };
    } catch (e) {
      result = { service, error: String(e) };
    }
    if (mine !== this.attempt) return;
    this.signing = null;
    this.signInResult = result;
    void this.refreshScope();
  }
  cancelSignIn = () => invoke<void>("sync_sign_in_cancel");
  signOut = (service: SyncService) => invoke<SyncConfig>("sync_sign_out", { service });
  test = (config: SyncConfig, password: string | null) => invoke<void>("sync_test", { config, password: password || null });
}

export const syncStore = new SyncStore();

/** Connects sync events to the app: remote ink to tabs, file changes to the library. */
export async function startSync(hooks: {
  remote: (path: string, update: Uint8Array, device: string) => void;
  changed: () => void;
  /** Share keys arrived from another device. */
  keys: () => void;
  /** A note was renamed on another device (then with its new title), or here to let in one of the same name. */
  moved: (from: string, to: string, title?: string) => void;
  /** Web: something to tell the user about the sign-in. */
  notice: (text: string) => void;
}) {
  if (!canSync) return;
  const web = native ? null : (await import("../web/sync/service")).webSync;
  const listen = async <T>(name: string, f: (e: { payload: T }) => void): Promise<unknown> => (web ? web.on(name, (payload: T) => f({ payload })) : tauriListen<T>(name, f));
  await syncStore.refreshScope();
  await listen<{ path: string; status: FileStatus }>("sync://status", (e) => {
    syncStore.status[e.payload.path] = e.payload.status;
  });
  await listen<{ path: string; update: number[] | Uint8Array; device: string }>("sync://remote", (e) =>
    hooks.remote(e.payload.path, new Uint8Array(e.payload.update), e.payload.device),
  );
  for (const name of ["sync://changed", "sync://conflict", "sync://trashed"]) await listen(name, () => hooks.changed());
  await listen<[string, string, string | null]>("sync://moved", (e) => {
    const [from, to, title] = e.payload;
    delete syncStore.status[from];
    hooks.moved(from, to, title ?? undefined);
    void syncNow(); // an open tab has moved along now, so its note can go on syncing
  });
  await listen("sync://keys", () => hooks.keys());
  await listen("sync://scope", () => (void syncStore.refreshScope(), hooks.changed()));
  await listen<string | null>("sync://swept", (e) => syncStore.swept?.(e.payload));
  await listen<Record<string, FileStatus>>("sync://statuses", (e) => (syncStore.status = { ...e.payload }));
  const ended = () => {
    syncStore.signInResult = null; // or Settings, opened next, would still say "signed in"
    hooks.notice("OneDrive sync has paused: Microsoft needs you to sign in again. Open Settings, then Sync.");
  };
  await listen("sync://ended", ended);
  void web?.resume().then((r) => {
    if (!r) return void (web.ended && ended());
    syncStore.signInResult = { service: "onedrive", ...r };
    void syncStore.refreshScope();
    hooks.notice(r.error ?? "Signed in to OneDrive. Now turn sync on for each folder in the library.");
  });
  // Back in the app (window focus, or Android resume): look for other devices' changes now.
  window.addEventListener("focus", () => void syncNow());
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void syncNow());
}
