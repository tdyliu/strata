/** "C:\\notes\\Trip.strata" -> "trip": the note name as Settings > Storage compares it. */
const stem = (path: string) => (path.split(/[\\/]/).pop() ?? "").replace(/\.strata$/i, "").trim().toLowerCase();

/** "Replace the existing note" never bins a note that is open in another tab: `openPaths` are the other tabs' files. */
export function canReplace(title: string, openPaths: string[]): boolean {
  const name = title.trim().toLowerCase();
  return !openPaths.some((p) => stem(p) === name);
}
