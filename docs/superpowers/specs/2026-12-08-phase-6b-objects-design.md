# Phase 6b: text boxes, images, sticky notes, lasso to image

_Design, 2026-12-08. Second half of phase 6 (tag v0.6.1). 6a (PDFs and export, v0.6.0) is done._

## Intent

Pages hold more than ink: typed labels and answers (on notes and on PDFs, which had only form fields until now), pictures, and comments that can be folded away. The owner rarely types, so text stays simple; the owner cares that it can grow through plugins, and that everything stays fast on weak devices. Notes and PDFs matter equally, so every object works the same on both and survives every export.

## Goals

1. **Text boxes.** One style per box (owner, 2026-12-08): font (sans, serif, mono), size, colour, alignment (left, centre, right), bold, italic. The box has a width; its height follows the text. Works on any page, PDF pages included.
2. **Images.** Insert from a file, paste from the clipboard, drag and drop (desktop). Move, resize, rotate, crop.
3. **Sticky notes.** A coloured square of typed text that folds to a small icon so it doesn't cover the page; tap the icon to open or close it.
4. **Lasso to image.** Selected ink becomes one image object, in one undo step.
5. **Lasso selects objects** alongside ink: move, scale, rotate, duplicate, delete, move to a layer, recolour (text and sticky colour).
6. **Every export shows objects:** PNG/JPEG, PSD/ORA, thumbnails, SVG, Universal PDF, Flatten & redact, and Strata PDF (as real PDF annotations that other viewers show and can edit).
7. **Plugin kinds** (owner, 2026-12-08): a plugin can register a new object kind (rich text, say) with `registerItemKind` and get drawing, editing, selection and export without core changes.
8. **Renderer-ready** (owner, 2026-12-08): objects draw through a small backend interface, not raw WebGL calls, so a WebGPU backend (phase 10, setting Renderer: Auto / WebGPU / WebGL2) can slot in.

## Non-goals

- Mixed styles inside one box, lists, links (a plugin can add them).
- Searching typed text from the library (deferred; the owner rarely types).
- Ink inside sticky notes; images as page templates (6a already has image pages).
- Bring forward / send back across ink (see Approaches).
- A WebGPU backend (phase 10).

## Anti-goals

- Pen latency or frame rate getting worse on pages without objects, or noticeably worse with a few dozen objects.
- A note that opens differently on an install without a plugin: a plugin kind must still show, as its last picture.
- Exports that drop or misplace objects (rotation, crop and layer order must match the screen).
- Photos eating memory: a 12-megapixel photo must not become a 48 MB texture on a low-end phone.

## Approaches

**Stacking (owner picked A).**
- **A. Objects under their layer's ink.** An object belongs to a layer and draws below that layer's strokes, so writing over a photo or a text box just works. To put an object over ink, move it to a higher layer. Stroke batching is unchanged. Sticky notes are page-level and draw above every layer.
- B. Full z-order: objects and strokes in one ordered list with forward/back. More flexible, but each object splits the stroke batches, costing frames on weak devices.

**Text richness (owner picked A).**
- **A. One style per box,** drawn once to a cached texture, real text in PDF.
- B. Mixed styles per box: about twice the editor, renderer and export work. Left to a plugin kind.

**Drawing objects (one sensible way).**
- **Textures in the existing WebGL renderer.** Each object becomes a texture: images from their decoded bitmap, text boxes and stickies drawn with Canvas 2D text then uploaded and cached until they change. While typing, a plain HTML text field sits exactly over the box; when editing ends the field goes and the texture shows.
- HTML overlays for every object: always above the canvas, so ink could never cover them. Breaks stacking A.
- Text as vector glyphs in WebGL: font parsing and layout code for no visible gain at note scale.

## Design

### Document model (format 5)

`pages[i].items?: Y.Array<Y.Map>`, in drawing order within each layer. Absent = no objects. Format 4 needs no conversion.

```
items?: Y.Array<Y.Map>
  id: string (UUID)
  kind: "text" | "image" | "sticky" | a plugin's kind
  layer?: string        layer id (absent/unknown = bottom layer); ignored for stickies
  x, y: number          page-local centre, world units
  w, h: number          unrotated size, world units (text/sticky h follows the text; stored for export and hit tests)
  rot?: number          degrees clockwise about the centre; absent = 0
  opacity?: number      0..1; absent = 1
  fallback?: string     sha-256 of a PNG in assets/: the object's last picture (plugin kinds only)
  data: kind-specific
    text:   text: Y.Text, style: { font: "sans"|"serif"|"mono", size, color, align, bold, italic }
    image:  asset: string (sha-256; assets/<sha>.png|jpg), crop?: [x, y, w, h] in image px
    sticky: text: Y.Text, color: "#RRGGBB", open: boolean, style as text (size, colour only)
```

`Y.Text` (not a plain string) so concurrent typing merges in phase 9, and so a rich-text plugin can use its attributes. Kind-specific keys sit on the item map itself (flat), like stroke keys, so they merge independently. Items live under `pages`, so the existing `Y.UndoManager` covers them.

### Object kinds registry

```ts
registerItemKind({
  kind, label,
  measure?(item): [w, h],                     // text: height from wrapped lines
  paint(item, ctx2d, scale): void | Promise,  // draws the object into a 2D canvas at scale
  editor?: { mount(el, item, view): Editor },  // HTML editor over the object (text, sticky)
  pdf?(item, page: PdfPageCtx): void,           // native PDF drawing / annotation; else a picture
  svg?(item): string,                           // native SVG; else a picture
  onLayer: boolean,                             // false: page-level, above all layers (sticky)
})
```

Built-ins (text, image, sticky) register through it. For a kind with no `pdf`/`svg`, exports embed a picture of `paint`. A plugin kind writes `fallback` whenever it changes; an install without the plugin draws `fallback` and offers no editing.

### Rendering

- `ItemBackend` interface: `texture(key, source: ImageBitmap | OffscreenCanvas | HTMLCanvasElement)`, `drawQuad(key, corners (world, 4 points), uv rect, clip, opacity)`, `drop(key)`. The WebGL `Renderer` implements it; nothing else calls WebGL for objects.
- `rebuild` draws, for each layer group: that layer's objects (array order), then its strokes. Layer opacity applies to both. After all layers: stickies. Then the selection overlay.
- Text textures are keyed by item id + content version + scale bucket. Buckets are powers of two of the on-screen scale (zoom × dpr), re-rendered when the zoom settles. **Standard** quality caps at 2×, texture side ≤ 2048; **High** caps at 4×, ≤ 4096 (follows the existing brush image quality setting; no new switch).
- Images decode into the existing page-bitmap LRU cache (Standard 96 MB, High 256 MB), so object and PDF bitmaps share one memory budget.
- Hidden layers hide their objects; locked layers lock them.

### Fonts

Bundle three OFL families (sans, serif, mono) covering Latin, Greek and Cyrillic, as woff2 under `app/static/fonts/`, loaded with `FontFace` before any text paints (exports and thumbnails wait for them). Other scripts render with the system fallback on screen. PDF export embeds a subset of the bundled font (`@pdf-lib/fontkit`); a box containing characters the font lacks is exported as a picture instead of text (builder's call; it keeps exports correct without shipping a 20 MB CJK font).

### Interaction

- **Text box tool** (new tool, `"textbox"`; the existing `"text"` tool stays PDF text selection). Tap a page: new box at the tap, editing. Drag: new box with that width. Tap an existing text box or sticky: edit it. Empty boxes are removed when editing ends.
- **Editing:** an HTML `<textarea>` transformed to the box (zoom, rotation, page rotation), styled to match. A small style bar above it: font, size, colour (current colour picker), alignment, bold, italic. Typing is one undo step per editing session. Esc or tapping outside ends editing. On Android the bar sits above the soft keyboard.
- **Insert menu** in the toolbar: Image (file picker, `image/*`; Android offers the camera there), Sticky note. **Paste** (Ctrl+V or long-press Paste on Android) inserts an image or, for plain text, a text box. **Drop** (desktop) inserts images at the drop point. New images are centred on the current page (or drop point), scaled to fit within 60% of the page.
- **Image intake:** longest side capped (Standard 2048 px, High 4096 px) and EXIF orientation applied, so every viewer and pdf-lib agree. PNG stays PNG, JPEG stays JPEG unless scaled or rotated (then re-encoded at 0.9). Stored with `addAsset`-style hashing as `assets/<sha>.png|jpg`.
- **Selection:** the lasso picks strokes and objects (an object is picked when its centre, or any corner, is inside the lasso). Tapping an object with the lasso tool selects it alone. Moves, rotations and uniform scales update `x, y, w, h, rot` (and a text box's font size scales with it). Selection actions gain: **Convert to image** (when only strokes are selected), **Crop** (one image), **Edit text** (one text box or sticky). Colour applies to text colour and sticky colour. Move-to-layer ignores stickies.
- **Stickies:** fixed icon 28 world units, sticky colour, at `x, y`. A tap (no movement) with any tool opens or closes it; open shows a square of `w × h` with the text. Default colours: yellow, pink, blue, green.
- **Lasso to image:** renders the selected strokes (with their layer opacities) on a transparent background at 200 dpi (Standard) or 300 dpi (High), clipped to their bounds, into one image object on the topmost selected stroke's layer, and deletes the strokes, in one transaction (one undo step).

### Export

- **PNG/JPEG, PSD/ORA, thumbnails, Flatten & redact:** come from the renderer, so they show objects once rendering does. PSD/ORA layers include their objects. Thumbnails include objects.
- **SVG:** text as `<text>` with one `<tspan>` per wrapped line (wrapping comes from the same layout as the screen), font families with generic fallbacks; images as cropped `<image>` data URIs; open stickies drawn, folded ones as the icon.
- **Universal PDF:** in page content, in layer order (objects then ink per layer, stickies last): text with the embedded font subset, images with crop via clip paths and rotation via `cm`, stickies drawn as shown.
- **Strata PDF:** objects become annotations in the same order as ink: text box → `/FreeText` (appearance stream with the font subset, `/Contents` the plain text, `/DA` approximate style), image → `/Stamp` with the image appearance, sticky → `/Text` (comment icon, `/Contents`, `/C` colour, `/Open` as stored). `/NM strata:item:<id>`, so reopening strips them like other Strata annotations and restores the objects from `strata.yjs`. Image assets travel as `strata-assets/<sha>.<ext>` attachments.
- **Lasso pictures** reuse the export picture path, extended from one stroke (`only`) to a set of ids.

### Format and docs

- `strata_format::FORMAT_VERSION` 5 and the `formatVersion` literal move together; 4 → 5 is a no-op migration. `FORMAT.md` gains the `items` model and the Strata PDF annotation mapping. `assets/<sha>.png|jpg` are already allowed.
- `DECISIONS.md` logs: stacking A, one style per box with plugin kinds, `ItemBackend`, fonts and the picture fallback for missing glyphs.

## Constraints

- Branch `phase-6b` from `main`; tag `v0.6.1`; ask the owner before pushing the tag.
- Pages without objects: no extra draw calls, no per-frame work.
- No object work on the pointer path while inking: texture rendering happens on rebuild or idle.
- Touch targets ≥ 44 px on Android; UI uses `docs/DESIGN.md` tokens; load frontend-design before UI tasks.
- Built-ins through registries (`registerItemKind`), per DECISIONS.

## Review focus

1. Stacking and order match across screen, SVG, Universal PDF and Strata PDF (object under ink on its layer, stickies on top).
2. Rotated and cropped images, on rotated pages, line up in every export.
3. A Strata PDF round trip keeps objects editable and leaves no duplicate annotations.
4. Memory: a page of large photos stays within the bitmap cache cap; text textures are dropped when objects leave the view.
5. A note with an unknown plugin kind opens and shows its fallback.
6. Undo: each create, edit session, transform, crop and convert is exactly one step.

## Calls made in writing this up (check these)

- New images on an infinite canvas fit within 60% of the visible area, centred on the view.
- Saving writes only assets still referenced by an item, stroke brush or background, so deleted photos don't bloat the file.
- A text box with glyphs the bundled fonts lack exports as a picture, not text.
- A tap (no movement) on a sticky opens or closes it with any tool; a drag that starts on it draws or lassos as usual.

## Left to the builder

Icon art for the Insert menu and sticky; exact style-bar layout (within DESIGN.md); which three font families (OFL, LGC coverage, small woff2); hit-test details for rotated objects; how the textarea tracks rotation (CSS transform).
