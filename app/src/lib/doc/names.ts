/** "C:\\notes\\Trip.strata" -> "trip": the note name as Settings > Storage compares it. */
const stem = (path: string) => (path.split(/[\\/]/).pop() ?? "").replace(/\.strata$/i, "").trim().toLowerCase();

/** A title made file-safe as the app does it (`base_name` in src-tauri/src/lib.rs). */
export function safeName(title: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = title.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "-").trim().replace(/\.+$/, "");
  return clean || "Untitled";
}

/** "Replace the existing note" never bins a note that is open in another tab: `openPaths` are the other tabs' files. */
export function canReplace(title: string, openPaths: string[]): boolean {
  const name = safeName(title).toLowerCase();
  return !openPaths.some((p) => stem(p) === name);
}

/** "Untitled", "Untitled 2": the names new notes get, which "replace" never acts on. */
export const isDefaultTitle = (title: string) => /^Untitled( \d+)?$/.test(title.trim());
