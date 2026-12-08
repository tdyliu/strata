# Phase 6a: PDF open, annotate, edit, export

_Design, 2026-12-08. Phase 6 is split in two: 6a (PDFs and the export menu, tag v0.6.0) and 6b (typed text boxes, images, sticky notes, lasso "convert to image", tag v0.6.1). This document covers 6a._

## Intent

Note taking and PDF work are equally important (owner, 2026-12-08). A PDF opened in Strata should feel like any other note: the same brushes, layers, lasso, undo, page manager and tabs. It should not feel like a separate viewer bolted on. Typical uses: annotating papers and slides, completing worksheets (which needs extra pages to work on), filling and signing forms, and redacting documents before sharing them.

## Goals

1. Open a `.pdf` in a tab from Open, from Explorer/Android "Open with", or from Share.
2. Annotate with any brush, on layers, with lasso, shapes and undo. Ink is page-local, as on notes.
3. Select and copy PDF text, and highlight it (text-snapped highlights, in addition to the highlighter brush).
4. Fill AcroForm fields (text, checkbox, radio, choice).
5. Add a signature: capture once, keep it in the device library, and place it as ink.
6. Page operations: add, delete, reorder, rotate, and insert pages between PDF pages. **Add page adds a page straight away with the default template** (owner, 2026-12-08), sized like the page beside it. The **page style menu** then changes a page's template, Samsung Notes-style, with a preview of every choice:
   - templates (blank, lined, grid, dots, Cornell, music);
   - a clean copy of a PDF page, so a worksheet can be redone;
   - pages from another PDF, picked from their thumbnails;
   - an image as a page.
7. **Per-folder default template** (owner, 2026-12-08). Any library folder, typically a top-level "notebook", can set a default template. It applies to new notes in that folder and its subfolders, unless a subfolder sets its own. It also applies to a PDF opened from that folder. Elsewhere, the app default applies.
8. Three PDF save modes (owner's names):
   - **Strata PDF:** ink as standard PDF ink and highlight annotations, form values kept as live fields, and a hidden copy of the Strata note attached. Other viewers see and can edit the annotations. Reopening the file in Strata restores fully editable ink, with brush textures and layers.
   - **Universal PDF:** everything baked into the page content as vector, with forms flattened and no hidden data. It looks identical in every viewer and printer, and text stays selectable.
   - **Flatten & redact:** every page rendered to an image at a chosen DPI (150 / 300 / 600) and written into a fresh PDF. No text, fonts, forms, annotations, metadata, outline, attachments or JavaScript survive. What you see is all there is.
9. **Convert to note:** save as `.strata`. PDF pages become page backgrounds, and the ink stays editable.
10. An **Export menu** for every tab, built as an exporter registry (`registerExporter`):
   - PDF (the three modes);
   - PNG and JPEG per page;
   - SVG per page;
   - `.strata` (a copy);
   - layered images: PSD, and OpenRaster (`.ora`), which GIMP and Krita open with layers.
11. Image templates and image pages, using the same page-background mechanism as PDF pages. This item was deferred from phase 3.
12. Register `.pdf` for Open with (Windows/Linux/macOS file associations; Android VIEW/SEND intents for `application/pdf`).

## Non-goals (6a)

- Typed text boxes, images as movable objects, sticky notes, lasso "convert to image": phase 6b.
- Cryptographic digital signatures. A signature here is ink.
- True vector redaction (removing glyphs under a box). Flatten & redact rasterizes instead.
- Saving encrypted PDFs. Opening a password-protected PDF prompts for the password; saving writes it unencrypted, and Strata says so.
- OCR, and XCF export (OpenRaster covers GIMP).

## Anti-goals

- **Flatten & redact leaking anything.** Any text, metadata or hidden object surviving a redact save is a failure, whatever else works.
- **PDFs feeling like a second app,** with different tools or gestures than notes.
- **Slow on low-end hardware.** The owner cares about this. A 300-page PDF must open quickly, and memory must stay bounded.

## Constraints

- Stack: pdf.js (`pdfjs-dist`) renders and extracts text; pdf-lib does page operations and export (spec).
- The document model stays Yjs. A PDF tab is a `NoteDoc`.
- Built-ins go behind registries (DECISIONS 2026-12-07): exporters, page-background kinds and add-page sources.
- Pen ink must never wait on PDF rendering.

## Approaches

- **A. A PDF is a note whose pages have PDF backgrounds (chosen by the owner).** The PDF bytes are an asset, and each page points to its source page. Every note tool works on PDFs unchanged, and convert-to-note is a plain `.strata` save. Strata PDF attaches the note, so reopening loses nothing.
- B. Use pdf.js's built-in annotation editor. Less work, but its ink is not Strata's brush engine, so PDFs would feel like a second app. Rejected.
- C. Like A without the attached note: on reopen, ink annotations are read back as plain strokes. Brush textures, layers and pressure are lost on every round trip. Rejected.

## Design

### Document model (format 4)

- A page may have `bg`: `{kind: "pdf", asset, index}`, `{kind: "image", asset}` or absent (paper plus template, as today). Page background kinds go through a registry, so a plugin can add one.
- A page has `w` and `h` when it has a background. A PDF page takes its own size, so mixed sizes are allowed. A page has `rotate` (0, 90, 180 or 270).
- Rotating a page rotates its ink with it: points are rewritten once, as one undo step.
- `assets/<sha-256>.pdf` and `assets/<sha-256>.png` / `.jpg` hold source files. Pages from several PDFs can share one note.
- `fields`: a Y.Map from AcroForm field name to value.
- `marks`: highlights per page, `{id, quads, color, text}`.
- Migration 3 → 4 needs no conversion.
- `layout` in `paper.ts` stacks pages of differing sizes.

### Opening a PDF

Open with creates a new tab and a `NoteDoc`: one page per PDF page, each with a `bg` pointing at the PDF asset. The tab remembers the source path and saves back to it.

If the PDF has a Strata attachment and its recorded PDF hash still matches the pages, Strata loads that note instead. The attachment's own copy of the original PDF is not stored, because the PDF's page content is the original.

Annotations that other apps added show as part of the background and are kept on save. Strata's own annotations are tagged (`/NM strata:<stroke id>`) and are skipped when rendering, so ink is never drawn twice.

### Rendering

- pdf.js runs in a worker. It renders a visible page to a bitmap at the current zoom, capped by the quality option (Standard / High, as for brushes). The bitmap is uploaded as a texture, and the page background shader draws it under the ruling and strokes.
- While zooming, the old bitmap is scaled. A sharper one is rendered once the view settles.
- Bitmaps are kept in an LRU cache with a byte cap. Off-screen pages drop to a thumbnail-sized bitmap.
- The text layer (pdf.js `TextLayer`) exists only for the visible page, and only while the Text select tool is active, so it never steals pen input.

### Tools

- **Text select:** a new tool. Dragging selects text, and an action bar offers Copy and Highlight (in the current colour). A highlight is a `mark`, stored and drawn as quads.
- **Forms:** pdf.js's annotation layer for widgets, shown as HTML inputs over the page. Values go into `fields` (undoable). The pen can always write over a field instead.
- **Signature:** in the tool wheel and the toolbar overflow. The first use opens a capture pad. Signatures are saved in the device library (strokes plus brush), and placing one drops its strokes as a lasso selection to move and scale.
- **Redaction marker:** a built-in brush, opaque black and square-tipped. If any page has redaction-marker ink, saving in Strata PDF or Universal mode warns that the content underneath is not removed, and offers Flatten & redact.

### Adding pages and page style (worksheets)

**Adding a page.** The page manager's Add button, and a "+" between pages in the page stack, insert a page at once. The page uses the note's default template and takes the size of the page before it, so a blank page added into a PDF matches the PDF.

**Page style menu.** It opens from the page manager, and from a page's overflow in the stack. It changes the template of the selected pages, or of the current page. Each choice is a thumbnail preview drawn at that page's size:

- every template;
- "Copy of page N" (the clean PDF page without ink);
- "From PDF…" (pick pages from another PDF's thumbnails, which replace or follow the page);
- "From image…".

Each choice can also be made "Default for this note", which sets `setup.template`. Sources are entries in a page-style registry. Moving pages between notes keeps backgrounds, and their assets are copied along.

**Folder default template.** `.strata-folder.json` gains `template`, a template id. The folder options menu in the library sets it, with the same previews. A new note's `setup.template` comes from the nearest folder up the tree that sets one, else from the app default. A PDF opened from inside the notes folder takes its folder's default as its `setup.template`, which is the template its added pages use. PDFs from elsewhere use the app default.

### Saving

- A PDF tab's default save mode is Strata PDF, written in place with the usual autosave rule (2 s after the last edit). The PDF is built in a worker, so the UI never stalls.
- Universal and Flatten & redact are "Save a copy as…" or Export only. A destructive mode never autosaves over the original.
- A note that has no PDF pages saves as `.strata`, exactly as today. Its Export menu still offers all three PDF modes, which build the PDF from scratch.

### Export

Each exporter registers `{id, label, extensions, options component?, run(doc, pages, options) -> files}`.

- **PDF:** pdf-lib builds it.
  - Ink becomes vector paths: each stroke's stamp coverage outline, filled in the stroke colour and opacity. Textured brushes (pencil, chalk, watercolour) are embedded as an image clipped to the stroke bounds, at the export DPI.
  - Strata PDF writes the same appearance into ink annotations.
- **PNG, JPEG, SVG:** per page. SVG uses the same vector paths as the PDF.
- **PSD:** via `ag-psd`. **OpenRaster:** a zip of PNG layers plus `stack.xml`. In both, each Strata layer becomes a raster layer and the background is the bottom layer.

## Left to the builder

- How stroke outlines are computed for vector export, and the exact error tolerance.
- The bitmap cache cap, and the zoom-settle delay.
- The order of implementation tasks and the test layout. TDD applies to format migration, layout with mixed sizes, rotate maths, the export builders (parse the output back with pdf.js), and the redact output (assert no text, fonts or metadata).
- UI details within `docs/DESIGN.md` tokens. Load frontend-design for the Add page sheet, save mode chooser, Export menu, text select bar and signature pad.

## Calls made by Claude (check these)

1. Strata PDF is the default save mode for opened PDFs, autosaving in place. The other two modes never overwrite the original.
2. Rotating a page rotates its ink.
3. Signatures are ink in the device library, placed as a lasso selection.
4. Typed text on PDFs waits for 6b's text boxes. Fillable form fields cover typing in 6a.
5. Layered export is PSD plus OpenRaster; XCF is dropped, because GIMP opens OpenRaster.
6. Password-protected PDFs open with a prompt and save unencrypted, with a notice.
7. Add page uses the note's default template immediately; changing a page's look is in the page style menu. Folder defaults inherit down the tree (any folder, not only top-level ones).
