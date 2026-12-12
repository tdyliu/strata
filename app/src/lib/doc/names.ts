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

/** The title to show for a note stored as `stem` (`shown_title` in crates/strata-format): notes may share a
 *  title, so their files are numbered, and that number isn't shown. A file renamed elsewhere shows that name. */
export function shownTitle(stem: string, title: string): string {
  const base = safeName(title);
  const numbered = stem === base || (stem.startsWith(`${base} `) && /^\d{1,3}$/.test(stem.slice(base.length + 1)));
  return title.trim() && numbered ? title : stem;
}

/** "Untitled", "Untitled 2": the names new notes get, which "replace" never acts on. */
export const isDefaultTitle = (title: string) => /^Untitled( \d+)?$/.test(title.trim());
