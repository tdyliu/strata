import type { LibFolder } from "./io";
import { DEFAULT_SETUP } from "./paper";

/**
 * The template new notes get at `path` (a folder, or a file inside one): the nearest folder up
 * the tree that sets one. Outside the library, or where none is set, the app default.
 */
export function folderTemplate(folders: LibFolder[], root: string, path: string | null): string {
  if (!path) return DEFAULT_SETUP.template;
  const byPath = new Map(folders.map((f) => [f.path, f]));
  let dir = byPath.has(path) ? path : path.replace(/[\\/][^\\/]*$/, "");
  for (let f = byPath.get(dir); f; f = byPath.get(dir)) {
    if (f.template) return f.template;
    if (f.parent === root) break;
    dir = f.parent;
  }
  return DEFAULT_SETUP.template;
}
