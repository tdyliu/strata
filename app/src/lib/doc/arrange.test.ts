import { describe, expect, it } from "vitest";
import { arrange } from "./arrange";
import type { LibNote } from "./io";

const n = (title: string, modified: number, extra: Partial<LibNote> = {}): LibNote => ({
  path: `/n/${title}.strata`,
  folder: "/n",
  name: `${title}.strata`,
  title,
  modified,
  created: 1000 - modified,
  pages: 1,
  thumb: null,
  error: null,
  ...extra,
});

const titles = (l: LibNote[]) => l.map((x) => x.title).join(",");

describe("arrange", () => {
  const notes = [n("Note 10", 1), n("note 2", 3), n("Café", 2, { tags: ["food"] }), n("Pinned", 0, { pinned: true })];

  it("puts pins first, then sorts", () => {
    expect(titles(arrange(notes, "modified"))).toBe("Pinned,note 2,Café,Note 10");
    expect(titles(arrange(notes, "created"))).toBe("Pinned,Note 10,Café,note 2");
    expect(titles(arrange(notes, "name"))).toBe("Pinned,Café,note 2,Note 10");
  });

  it("matches titles and tags, ignoring case and accents", () => {
    expect(titles(arrange(notes, "name", "CAFE"))).toBe("Café");
    expect(titles(arrange(notes, "name", "foo"))).toBe("Café");
    expect(titles(arrange(notes, "name", "", "food"))).toBe("Café");
  });
});
