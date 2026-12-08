import type { LibNote } from "./io";

export type Sort = "modified" | "created" | "name";

/**
 * Notes to show, pinned first, then by `sort` (newest first for dates, A to Z for names).
 * A query matches titles and tags, case and accents ignored; `tag` keeps only notes with that tag.
 */
export function arrange(notes: LibNote[], sort: Sort, query = "", tag = ""): LibNote[] {
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const q = fold(query.trim());
  const name = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return notes
    .filter((n) => !tag || n.tags?.includes(tag))
    .filter((n) => !q || fold(n.title).includes(q) || n.tags?.some((t) => fold(t).includes(q)))
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) ||
        (sort === "name" ? name.compare(a.title, b.title) : b[sort] - a[sort]) ||
        name.compare(a.title, b.title),
    );
}
