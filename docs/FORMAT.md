# `.strata` file format

_Format version 5. Implemented in `crates/strata-format` (container) and `app/src/lib/doc/note.ts` (document model)._

## Container

A `.strata` file is a ZIP archive. MIME type: `application/vnd.strata.notes+zip`.

| Entry | Compression | Content |
|---|---|---|
| `mimetype` | stored, **first entry** | the ASCII MIME type, no newline. Tools can identify the file from byte 38 on, as with ODF and EPUB. |
| `manifest.json` | deflate | see below |
| `doc.yjs` | deflate | the Yjs document state (`Y.encodeStateAsUpdate`) |
| `snapshots/<unix-ms>.ysnap` | deflate | Yjs snapshots (`Y.encodeSnapshot`), one per revision marker |
| `thumbs/<page-id>.png` | stored | page thumbnails, 480 px wide, one per page, rewritten on every save |
| `assets/…` | stored | brush images as `assets/<sha-256>.png` (phase 4); images and embedded PDFs (phase 6) |

No other entry names are allowed. Readers reject names outside `assets/`, `thumbs/` and `snapshots/`, and names with empty, `.` or `..` segments or backslashes. Directory entries are ignored.

## `manifest.json`

```json
{
  "formatVersion": 5,
  "appVersion": "0.2.0",
  "title": "Field notes",
  "pages": ["7f0c…", "…"],
  "thumbnails": { "7f0c…": "thumbs/7f0c….png" },
  "modified": 1796700468845,
  "docId": "3b1e…-…",
  "revisions": [{ "ms": 1796700468845, "device": "DESKTOP-PC" }]
}
```

`pages` repeats the page order from `doc.yjs` so a library can list a note without loading Yjs. `title`, `thumbnails` and `modified` are optional on read.

`docId` (since v0.7) identifies one note across devices: sync merges two copies only when their ids match, so unrelated notes with the same name never fuse. A new note gets a random UUID; "Save as" to another file and "Save as copy" get a fresh one. Files without it read as `""` and get one on their next save. `revisions` (since v0.7) records which device wrote each `snapshots/<ms>.ysnap`; markers without an entry show as an unknown device. Both are optional on read, so the format version is unchanged.

`shareKeys` (since v0.9, optional, absent until a note is first shared) lists the note's collaboration keys as `{ "pub": <base64url SPKI>, "priv": <base64url PKCS#8> }` ECDSA P-256 pairs. They live in the manifest, not the Yjs doc, so only people who hold the file can sign invites; browser guests never see them. Sync merges two manifests by keeping every distinct key (older file's first), and a new `docId` starts with none.

## Versioning

- Readers refuse a `formatVersion` newer than they know, with a message to update Strata.
- Older manifests are migrated step by step in `strata_format::migrate` before parsing. Version 1 is the first.
- Version 2 (v0.4) adds the `brushes` map and brush images. Version 1 needs no conversion: its brush ids `pen`, `pencil` and `marker` read as the legacy brushes.
- Version 3 (v0.5) adds page layers and the stroke keys `layer`, `opacity` and `shape`. Version 2 needs no conversion: a page without `layers` has one implicit layer (`"base"`), and strokes without `layer` belong to it.
- Version 4 (v0.6) adds page backgrounds (`bg`), per-page sizes (`w`, `h`), page rotation (`rotate`), form values (`fields`) and highlights (`marks`). Version 3 needs no conversion: all are optional.
- Version 5 (v0.6.1) adds page objects (`items`): text boxes, images, sticky notes and plugin kinds. Version 4 needs no conversion: a page without `items` has none.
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
brushes: Y.Map<string>    brush key -> brush definition JSON (see "Brushes")
collab:grants: Y.Array     (v0.9) signed sharing grants { g, at, sig }: revoke, role, remove, client, reset; trusted only if signed by a manifest share key
collab:links: Y.Array      (v0.9) share links made: { linkId, role, perms, expires }; written by members only
pages: Y.Array<Y.Map>
  id: string (UUID)
  template: string          "blank" | "lined" | "grid" | "dots" | "cornell" | "music" | a plugin's id; absent = blank
  bg?: { kind: "pdf", asset, index } | { kind: "image", asset }
                            page background; asset is the sha-256 of `assets/<sha>.pdf|png|jpg`, index the PDF page (0-based)
  w?, h?: number            the page's own size (world units), unrotated; absent = from setup
  rotate?: 0 | 90 | 180 | 270   clockwise; the shown size swaps w and h at 90 and 270
  fields?: Y.Map            PDF form values on this page: field name -> string (text, choice, radio export value) or boolean (checkbox); per page, so copies of a page fill separately
  marks?: Y.Array<Y.Map>    text highlights: id, quads (8 numbers per quad, page-local, PDF QuadPoints order), color, text
  items?: Y.Array<Y.Map>    page objects; within a layer, drawn in array order under that layer's strokes; stickies above every layer
    id: string (UUID)
    kind: "text" | "image" | "sticky" | a plugin's kind
    layer?: string          layer id; absent or unknown = the bottom layer; ignored for stickies
    x, y: number            page-local centre
    w, h: number            unrotated size (text and sticky: h follows the text)
    rot?: number            degrees clockwise about the centre; absent = 0
    opacity?: number        0..1; absent = 1
    fallback?: string       sha-256 of `assets/<sha>.png`: a plugin kind's last picture, drawn when the plugin is missing
    text:   text: Y.Text, style: { font: "sans"|"serif"|"mono", size, color, align: "left"|"center"|"right", bold, italic }
    image:  asset: string (sha-256), ext: "png"|"jpg" (the file is `assets/<sha>.<ext>`), crop?: [x, y, w, h] as fractions (0..1) of the image, so it survives rescaling
    sticky: text: Y.Text, color: "#RRGGBB", open: boolean, style (as text; size and colour used)
  layers?: Y.Array<Y.Map>   bottom to top; absent = one implicit layer { id: "base", name: "Layer 1" }
    id: string, name: string, hidden: boolean, locked: boolean, opacity: number (0..1)
  strokes: Y.Array<Y.Map>   drawn layer by layer (bottom first), then in array order
    id: string (UUID)
    brush: string       a key in `brushes` (16 hex chars); v1 notes: "pen" | "pencil" | "marker"
    color: "#RRGGBB"
    size: number        diameter at full pressure, world units
    pressure: { kind: "exp", k } | { kind: "points", points: [x, y][] }
    seed?: string       jitter seed, when not the id (pieces cut by the partial eraser keep the original's)
    skip?: number       stamps of the original before this piece, so its texture lines up
    layer?: string      layer id; absent or unknown = the page's bottom layer
    opacity?: number    0..1, multiplied with the brush's; absent = 1
    shape?: string      JSON of a snapped shape's parameters (see `ink/shapes.ts`), while shapes stay editable
    points: Uint8Array  float32 little-endian, 6 per input sample:
                        x, y (page-local), pressure (raw 0..1), tiltX, tiltY (deg), t (ms from stroke start)
```

Points are relative to their page's top-left corner, so reordering pages never touches ink. On an infinite canvas the page origin is the world origin. Paged notes stack their pages top to bottom with a 32-unit gap; that layout is derived, not stored.

Render data (stamps) is derived from `points` and never stored.

### Brushes

A stroke's brush key is a hash of the brush definition's canonical JSON (keys sorted), so a brush used by many strokes is stored once. The definition is a snapshot: editing the brush in the library changes new strokes only. A definition has `v: 1` and these fields: `name`, `tip` (`image`, `hardness`, `roundness`), `angle` (`mode`: fixed, follow or tilt; `deg`), `spacing`, `scatter`, `jitter` (`size`, `opacity`, `hue`, `angle`), `grain` (`image`, `strength`, `scale`, `mode`: moving or stamped), `dynamics` (`size`, `opacity`, `flow`, `hue`, each `{input, curve, min}` with input none, pressure, tilt or velocity), `tiltWiden`, `stabilizer` (`streamline`, `lag`), `taper` (`in`, `out`), `size` (`min`, `max`, `default`), `opacity`, `flow`, `buildup`, `blend` (normal or multiply), `eraser` (null, stroke or partial) and `redact` (true only for the redaction marker; absent otherwise, so older brush hashes are unchanged). Readers pass it through `normalize`, which fills missing fields and clamps values; an unreadable definition draws as the legacy pen. `image` fields are sha-256 names of PNGs in `assets/`. A missing image falls back to the procedural tip, or to no grain.

Brush packs (`.strata-brushes`) use the same definitions: a zip of `pack.json` (`{v: 1, sets: [{id, name, brushes: [{id, base, def}]}]}`) and `assets/<sha-256>.png`. Brush, colour and size are separate map keys so they can be edited later and merge independently.

## Revisions

`doc.yjs` already holds the whole history. A `.ysnap` file is a small state vector plus delete set. Combined with `doc.yjs` it rebuilds the document as it was at that moment (`Y.createDocFromSnapshot`). Strata adds one on every explicit save, and at most every 5 minutes during autosave. The revision browser (phase 7) lists them.

## Strata PDF

A PDF tab saves as a Strata PDF: an ordinary PDF that any viewer shows with the ink, plus what Strata needs to reopen it editable.

- Ink is drawn as annotations: `/Ink` with an appearance stream for ribbon brushes, `/Stamp` with a picture for textured ones. Highlights are `/Highlight` annotations. Every annotation Strata writes has `/NM strata:<id>` (`strata:mark:<id>` for highlights).
- Page objects (format 5) are annotations too, in the same order as on screen: each layer's objects under that layer's ink, sticky notes last. Each has `/NM strata:item:<id>` and an appearance stream drawn as Universal PDF draws the object.
  - Text box: `/FreeText`, `/Contents` the typed text.
  - Sticky note: `/Text`, `/Contents` its text, `/Open` whether it's unfolded, `/C` its paper colour.
  - Image and any other kind: `/Stamp`.
- Form values are written into the form fields.
- Embedded files: `strata.yjs` (the note's Yjs document), `strata.json` (`{v: 1, pages, app: "Strata"}`) and `strata-assets/<sha>.<png|jpg>` (brush images and image objects).
- On open, if `strata.json` and `strata.yjs` are present and `pages` equals the PDF's page count, the note is loaded from `strata.yjs`. The background becomes the PDF with every `strata:` annotation and `strata*` attachment removed, and each page's `bg` points at its page in it. If the counts differ, another app changed the pages: the PDF opens as a plain PDF, with Strata's ink as part of the page, and a notice says so.
- Universal PDF draws everything into the page content and flattens the form. Text boxes are real text in a subset of the bundled IBM Plex face (text the face can't show, such as CJK, goes in as a picture); sticky notes and objects of unknown kinds are pictures. Flatten & redact writes a new PDF with one JPEG per page and only `Producer` set. Neither replaces the PDF that is open.

## Saving

- Plain paths are written to `<name>.strata-tmp`, then renamed over the target, so a crash never leaves a half-written file.
- Android `content://` URIs are written in place through the content resolver.
