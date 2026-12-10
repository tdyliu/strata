import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { native, syncNow } from "./io";

/** Mirrors `strata_sync::FileStatus`. */
export type FileStatus =
  | { state: "synced" }
  | { state: "syncing" }
  | { state: "queued" }
  | { state: "offline" }
  | { state: "error"; message: string };

/** Mirrors `sync::SyncConfig`. */
export interface SyncConfig {
  url: string;
  user: string;
  base: string;
  device: string;
  enabled: boolean;
  hasPassword?: boolean;
}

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
  /** Synced folders (absolute; the notes folder itself for loose notes). */
  folders: string[] = $state([]);

  async refreshFolders() {
    if (native) this.folders = await invoke<string[]>("sync_folders").catch(() => []);
  }

  async setFolder(path: string, on: boolean) {
    await invoke("sync_set_folder", { path, on });
    await this.refreshFolders();
  }

  getConfig = () => invoke<SyncConfig>("sync_config_get");
  setConfig = (config: SyncConfig, password: string | null) => invoke<void>("sync_config_set", { config, password: password || null });
  test = (config: SyncConfig, password: string | null) => invoke<void>("sync_test", { config, password: password || null });
}

export const syncStore = new SyncStore();

/** Connects sync events to the app: remote ink to tabs, file changes to the library. */
export async function startSync(hooks: {
  remote: (path: string, update: Uint8Array, device: string) => void;
  changed: () => void;
}) {
  if (!native) return;
  syncStore.status = await invoke<Record<string, FileStatus>>("sync_status").catch(() => ({}));
  await syncStore.refreshFolders();
  await listen<{ path: string; status: FileStatus }>("sync://status", (e) => {
    syncStore.status[e.payload.path] = e.payload.status;
  });
  await listen<{ path: string; update: number[]; device: string }>("sync://remote", (e) =>
    hooks.remote(e.payload.path, new Uint8Array(e.payload.update), e.payload.device),
  );
  for (const name of ["sync://changed", "sync://conflict", "sync://trashed"]) await listen(name, () => hooks.changed());
  await listen("sync://folders", () => syncStore.refreshFolders());
  // Back in the app (window focus, or Android resume): look for other devices' changes now.
  window.addEventListener("focus", () => void syncNow());
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void syncNow());
}
