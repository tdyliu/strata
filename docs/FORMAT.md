# `.strata` file format

_Format version 1. Implemented in `crates/strata-format` (container) and `app/src/lib/doc/note.ts` (document model)._

## Container

A `.strata` file is a ZIP archive. MIME type: `application/vnd.strata.notes+zip`.

| Entry | Compression | Content |
|---|---|---|
| `mimetype` | stored, **first entry** | the ASCII MIME type, no newline. Tools can identify the file from byte 38 on, as with ODF and EPUB. |
| `manifest.json` | deflate | see below |
| `doc.yjs` | deflate | the Yjs document state (`Y.encodeStateAsUpdate`) |
| `snapshots/<unix-ms>.ysnap` | deflate | Yjs snapshots (`Y.encodeSnapshot`), one per revision marker |
| `thumbs/<page-id>.png` | stored | page thumbnails, 480 px wide, one per page, rewritten on every save |
| `assets/…` | stored | images, embedded PDFs, brushes (from phases 4 and 6) |

No other entry names are allowed. Readers reject names outside `assets/`, `thumbs/` and `snapshots/`, and names with empty, `.` or `..` segments or backslashes. Directory entries are ignored.

## `manifest.json`

```json
{
  "formatVersion": 2,
  "appVersion": "0.2.0",
  "title": "Field notes",
  "pages": ["7f0c…", "…"],
  "thumbnails": { "7f0c…": "thumbs/7f0c….png" },
  "modified": 1796700468845
}
```

`pages` repeats the page order from `doc.yjs` so a library can list a note without loading Yjs. `title`, `thumbnails` and `modified` are optional on read.

## Versioning

- Readers refuse a `formatVersion` newer than they know, with a message to update Strata.
- Older manifests are migrated step by step in `strata_format::migrate` before parsing. Version 1 is the first.
- Saving always writes the current version.

## Document model (`doc.yjs`)

The Yjs doc is created with `gc: false`, so deleted content stays in the state. That makes every past revision rebuildable.

```
setup: Y.Map                (absent before v0.3: read as an infinite canvas)
  paper: "a4" | "letter" | "a5" | "custom" | "infinite" | "endless"
  w, h: number              custom portrait size, world units (96 per inch)
  landscape: boolean
  color: "#RRGGBB"          paper colour
  template: string          template id for new pages
pages: Y.Array<Y.Map>
  id: string (UUID)
  template: string          "blank" | "lined" | "grid" | "dots" | "cornell" | "music" | a plugin's id; absent = blank
  strokes: Y.Array<Y.Map>
    id: string (UUID)
    brush: "pen" | "pencil" | "marker"
    color: "#RRGGBB"
    size: number        diameter at full pressure, world units
    pressure: { kind: "exp", k } | { kind: "points", points: [x, y][] }
    points: Uint8Array  float32 little-endian, 6 per input sample:
                        x, y (page-local), pressure (raw 0..1), tiltX, tiltY (deg), t (ms from stroke start)
```

Points are relative to their page's top-left corner, so reordering pages never touches ink. On an infinite canvas the page origin is the world origin. Paged notes stack their pages top to bottom with a 32-unit gap; that layout is derived, not stored.

Render data (stamps) is derived from `points` and never stored. Brush, colour and size are separate map keys so they can be edited later and merge independently.

## Revisions

`doc.yjs` already holds the whole history. A `.ysnap` file is a small state vector plus delete set. Combined with `doc.yjs` it rebuilds the document as it was at that moment (`Y.createDocFromSnapshot`). Strata adds one on every explicit save, and at most every 5 minutes during autosave. The revision browser (phase 7) lists them.

## Saving

- Plain paths are written to `<name>.strata-tmp`, then renamed over the target, so a crash never leaves a half-written file.
- Android `content://` URIs are written in place through the content resolver.
