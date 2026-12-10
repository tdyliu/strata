# Phase 6b: Text boxes, images, sticky notes, lasso to image — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pages hold typed text boxes, images and sticky notes alongside ink, on notes and PDFs alike; the lasso selects and transforms them and can turn ink into an image; every export shows them.

**Architecture:** Each page gains an `items` Y.Array (format 5). Objects are kinds in a registry (`registerItemKind`); each paints into a 2D canvas that the renderer uploads as a texture through a small `ItemBackend` interface, drawn per layer under that layer's ink (stickies above all layers). Exporters draw objects natively (PDF text and annotations, SVG) or as pictures.

**Tech Stack:** Svelte 5, TypeScript, WebGL2, Yjs (`Y.Text`), `pdf-lib` + `@pdf-lib/fontkit`, Canvas 2D text, Rust/Tauri 2, vitest, cargo test, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-phase-6b-objects-design.md`. Also read `docs/DECISIONS.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN.md`, `docs/FORMAT.md`.

## Global Constraints

- Branch `phase-6b` from `main`. Tag `v0.6.1` at the end; **ask the owner before pushing the tag** (it starts the public release).
- Bash needs `export PATH="$HOME/.cargo/bin:$PATH"`. From `app/`: `pnpm test`, `pnpm check`; from repo root: `cargo test --workspace`.
- Format version becomes **5**: `strata_format::FORMAT_VERSION` and the `formatVersion` literal in `tabs.svelte.ts` `write()` move together. 4 → 5 needs no conversion.
- Stacking: per layer, objects (array order) then that layer's strokes; stickies after all layers. Layer opacity/hidden/locked apply to objects.
- Text: one style per box: `font` `"sans" | "serif" | "mono"`, `size`, `color`, `align` `"left" | "center" | "right"`, `bold`, `italic`.
- Quality follows `imageQuality()`: text zoom buckets cap **2× / texture side 2048** (Standard) and **4× / 4096** (High); image intake longest side **2048 px** (Standard) / **4096 px** (High); lasso-to-image **200 dpi** (Standard) / **300 dpi** (High).
- Sticky icon **28** world units; colours yellow `#FFE58A`, pink `#FFB8C9`, blue `#A8D8FF`, green `#B9F0B0`; default open size **200 × 200**.
- New images fit within **60%** of the page (infinite canvas: of the visible area).
- Strata PDF object annotations carry `/NM strata:item:<id>`; image assets travel as `strata-assets/<sha>.<ext>`.
- Pages without objects: no extra draw calls or per-frame work. No object texture work on the pointer path while inking.
- Built-ins through `registerItemKind`. UI uses `docs/DESIGN.md` tokens; load frontend-design before UI tasks (5, 6, 7, 8). Touch targets ≥ 44 px on Android.
- Exact names: tool `"textbox"` (UI "Text box"); the existing `"text"` tool stays PDF text selection. Selection actions "Convert to image", "Crop", "Edit text". Toolbar menu "Insert" with "Image" and "Sticky note".

## Review Focus

1. **Export order and alignment.** A rotated, cropped image under ink on layer 1, a text box on layer 2, a sticky on top, on a page rotated 90°: screen, PNG, SVG, Universal PDF and Strata PDF agree. Pinned in Tasks 11, 12, 13 (shared fixture `objectsFixture()` from Task 1).
2. **Strata PDF round trip.** Save, reopen: objects editable, no `strata:item:` annotations left in the background, no duplicates on a second save. Pinned in Task 13.
3. **Big photos.** A 6000 × 4000 JPEG with EXIF orientation 6 is stored upright and ≤ the quality cap; ten of them on a page stay within the bitmap cache cap. Pinned in Task 4 and Task 3.
4. **Unknown plugin kind.** A note whose item has `kind: "x-rich"` and a `fallback` opens, draws the fallback, selects and moves, but offers no Edit. Pinned in Task 3 and Task 7.
5. **Undo granularity.** Create, one editing session, transform, crop, convert: each exactly one undo step. Pinned in Tasks 1, 5, 7, 8, 9.
6. **Missing glyphs.** A text box with `漢字` exports as a picture in PDF, not as broken text. Pinned in Task 12.

---

### Task 1: Format 5 and the items model

**Files:**
- Modify: `crates/strata-format/src/lib.rs` (FORMAT_VERSION 5, 4 → 5 no-op migrate), `app/src/lib/doc/tabs.svelte.ts` (`formatVersion: 5`), `app/src/lib/doc/note.ts`, `docs/FORMAT.md`
- Create: `app/src/lib/doc/items.ts`, `app/src/lib/doc/fixtures.ts`
- Test: `app/src/lib/doc/items.test.ts`, crate tests

**Interfaces:**
- Produces (`items.ts`):
  - `type TextStyle = { font: "sans" | "serif" | "mono"; size: number; color: string; align: "left" | "center" | "right"; bold: boolean; italic: boolean }`
  - `interface ItemBase { id: string; kind: string; layer?: string; x: number; y: number; w: number; h: number; rot: number; opacity: number; fallback?: string }`
  - `type Item = ItemBase & ({ kind: "text"; text: string; style: TextStyle } | { kind: "image"; asset: string; ext: "png" | "jpg"; crop?: [number, number, number, number] } | { kind: "sticky"; text: string; color: string; open: boolean; style: TextStyle } | { kind: string; [k: string]: unknown })`
  - Narrowed aliases `TextItem`, `ImageItem`, `StickyItem` for the three built-in members.
  - `readItem(m: Y.Map<unknown>): Item`; `itemCorners(it: ItemBase): [number, number][]` (page-local, rotated, clockwise from top-left); `itemBox(it: ItemBase): [x0, y0, x1, y1]`.
- Produces (`NoteDoc`): `items(page): Y.Array<Y.Map<unknown>>` (creates lazily), `addItem(page, init: Omit<Item, "id">): string`, `updateItems(page, edits: { id: string; patch: Partial<Item> }[])`, `setItemText(page, id, text: string)` (replaces the `Y.Text` content), `deleteItems(page, ids)`, `duplicateItems(page, ids, dx, dy): string[]`, `itemsToLayer(page, ids, layer)`. Each is one undo step. `deleteLayer` also deletes that layer's items; `exportPages`/`insertPages`/`duplicatePage` carry items; `rotatePages` rotates item centres and adds to `rot`.
- Produces (`fixtures.ts`): `objectsFixture(): { doc: NoteDoc; files: Map<string, Uint8Array> }` — one 612×792 page rotated 90, layer 1 with a 40×30 PNG image (rot 30, crop), layer 2 with a text box, one open sticky, ink on both layers.

- [ ] **Step 1: Failing tests:** crate `reads_format_4_as_5`, `refuses_format_6`; `items.test.ts`: `addItem then readItem round-trips each built-in kind`, `itemCorners rotates about the centre` (w 20 h 10 at (0,0) rot 90 → corners `[[5,-10],[5,10],[-5,10],[-5,-10]]` within 1e-6), `addItem/updateItems/deleteItems are one undo step each`, `deleteLayer removes its items`, `rotatePages turns item centres and rot`, `duplicatePage copies items with new ids`.
- [ ] **Step 2:** `cargo test --workspace` and `pnpm test` → new tests fail.
- [ ] **Step 3:** Implement. Kind data keys sit flat on the item map; `text` is a `Y.Text`.
- [ ] **Step 4:** Tests and `pnpm check` pass. Update `FORMAT.md` (version 5 bullet, `items` block from the spec).
- [ ] **Step 5:** Commit `feat(format): format 5 with page objects`.

### Task 2: Kinds registry, text layout and fonts

**Files:**
- Create: `app/src/lib/items/kinds.ts`, `app/src/lib/items/textlayout.ts`, `app/src/lib/items/fonts.ts`, `app/src/lib/items/builtins.ts`, `app/static/fonts/*.woff2` (+ `OFL.txt`)
- Test: `app/src/lib/items/kinds.test.ts`, `app/src/lib/items/textlayout.test.ts`

**Interfaces:**
- Produces (`kinds.ts`): `interface ItemKind { kind: string; label: string; onLayer: boolean; measure?(it: Item, ctx: CanvasRenderingContext2D): [number, number]; paint(it: Item, ctx: CanvasRenderingContext2D, scale: number): void | Promise<void>; editable: boolean }` (Task 11 adds `svg?`, Task 12 adds `pdf?`); `registerItemKind(k: ItemKind)`; `itemKind(kind: string): ItemKind | undefined`; `fallbackKind: ItemKind` (paints `fallback` asset, not editable).
- Produces (`textlayout.ts`): `layoutText(text: string, style: TextStyle, width: number, measure: (s: string) => number): { lines: string[]; height: number }` (wraps on spaces, breaks over-long words, keeps blank lines; line height `1.3 × size`); `cssFont(style: TextStyle): string`.
- Produces (`fonts.ts`): `FONT_FAMILIES: Record<TextStyle["font"], string>`, `fontsReady(): Promise<void>` (loads the bundled `FontFace`s once), `fontBytes(font, bold, italic): Promise<Uint8Array>` (for PDF embedding), `covers(font: TextStyle["font"], text: string): Promise<boolean>`.
- `builtins.ts` registers `text`, `image`, `sticky` (paint only here; `pdf`/`svg` added in Tasks 11–13).

- [ ] **Step 1:** Choose three OFL families with Latin/Greek/Cyrillic coverage, regular/bold/italic/bold-italic, woff2 total ≤ 1.5 MB. Add to `app/static/fonts/` with `OFL.txt`. Record the choice in `DECISIONS.md`.
- [ ] **Step 2: Failing tests:** `layoutText wraps at width` (measure = `s.length * 10`, width 50, `"aaa bbb ccc"` → `["aaa", "bbb", "ccc"]`), `breaks a word longer than the width`, `keeps blank lines`, `height is lines × 1.3 × size`; `registerItemKind replaces by kind`, `itemKind("x-rich") is undefined and fallbackKind is not editable`.
- [ ] **Step 3:** `pnpm test` → fail. Implement. Text boxes paint lines with `cssFont`, colour, align; stickies paint a filled square (open) or 28-unit icon (folded) with a fold corner; images paint their cropped bitmap.
- [ ] **Step 4:** `pnpm test && pnpm check` pass. Commit `feat(items): object kinds, text layout and bundled fonts`.

### Task 3: Drawing objects

**Files:**
- Create: `app/src/lib/items/backend.ts`, `app/src/lib/items/textures.ts`
- Modify: `app/src/lib/ink/renderer.ts` (implements `ItemBackend`; `DrawGroup` gains `objects`; `rebuild` gains `top` for stickies), `app/src/lib/ink/engine.ts` (builds object draws per layer, re-renders text at settled zoom), `app/src/lib/pdf/bg.ts` (image item bitmaps through `BgCache`)
- Test: `app/src/lib/items/textures.test.ts`, `app/tests/smoke.spec.ts`

**Interfaces:**
- Produces (`backend.ts`): `interface ItemBackend { texture(key: string, src: TexImageSource): void; has(key: string): boolean; drawQuad(key: string, corners: number[] /* 8, world */, uv: [number, number, number, number], clip: Rect, opacity: number): void; drop(key: string): void }`; `interface ObjectDraw { key: string; corners: number[]; uv: [number, number, number, number]; clip: Rect; opacity: number }`.
- Produces (`textures.ts`): `zoomBucket(screenScale: number, quality: "standard" | "high"): number` (smallest power of two ≥ scale, min 1, max 2 or 4); `textureKey(it: Item, version: number, bucket: number): string`; `class ItemTextures { constructor(backend: ItemBackend); ensure(it: Item, version: number, bucket: number): string | null /* null while painting */; sweep(liveKeys: Set<string>): void }` — paints on idle (`requestIdleCallback`, fallback `setTimeout 0`), never during a stroke; texture side capped 2048/4096.
- Consumes: Task 2 `itemKind`, `fallbackKind`; Task 1 `readItem`, `itemCorners`.

- [ ] **Step 1: Failing tests:** `zoomBucket` (`0.6→1`, `1.5→2`, `3→2` standard, `3→4` high, `9→4` high); `textureKey changes with version and bucket`; `sweep drops keys not live` (fake backend records `drop`).
- [ ] **Step 2:** `pnpm test` → fail. Implement `textures.ts`; Renderer: one textured-quad program, `drawQuad` with clip, `rebuild` draws each group's `objects` before its items, then `top`. Engine: per page per layer, `ObjectDraw`s for ready textures; schedule painting for missing ones and rebuild when ready. Unknown kinds draw with `fallbackKind`. Hidden layers skip objects.
- [ ] **Step 3: Smoke test** `objects draw under ink`: load `objectsFixture`, screenshot pixel at the text box centre is text colour where no ink, ink colour where layer-2 ink crosses it.
- [ ] **Step 4: Memory check** in `textures.test.ts`: `ten 4096² images stay within the cache cap` via `BgCache` with a fake size function (Review Focus 3).
- [ ] **Step 5:** `pnpm test && pnpm check && pnpm exec playwright test` pass. Run `app/scripts/perf-brushes.mjs` on a page without objects: frame time unchanged within noise vs `main`. Commit `feat(render): draw page objects through ItemBackend`.

### Task 4: Image intake, Insert menu, paste and drop

**Files:**
- Create: `app/src/lib/items/intake.ts`, `app/src/lib/components/InsertMenu.svelte`
- Modify: `app/src/routes/+page.svelte` (toolbar Insert, paste and drop handlers), `app/src/lib/doc/tabs.svelte.ts` (save writes only referenced assets)
- Test: `app/src/lib/items/intake.test.ts`, `app/src/lib/doc/tabs` save test (existing file or new `assets.test.ts`)

**Interfaces:**
- Produces (`intake.ts`): `exifOrientation(jpeg: Uint8Array): number` (1–8; 1 if none); `intakeImage(bytes: Uint8Array, mime: string, maxSide: number): Promise<{ bytes: Uint8Array; ext: "png" | "jpg"; w: number; h: number }>` (applies orientation, scales to `maxSide`, keeps original bytes when neither applies, re-encodes JPEG at 0.9); `placeImage(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, img, at?: [number, number], view?: Rect): Promise<string>` (hashes, `files.set("assets/<sha>.<ext>")`, adds item sized to ≤ 60%, on the active layer); `referencedAssets(doc: NoteDoc): Set<string>`.
- Consumes: Task 1 `addItem`.

- [ ] **Step 1: Failing tests:** `exifOrientation reads 6 from a fixture JPEG header`; `intakeImage keeps small PNG bytes unchanged`; `intakeImage scales a 6000×4000 image to 2048 longest side` (Review Focus 3); `placeImage fits within 60% of a 612×792 page`; `referencedAssets includes item, bg and brush assets and not a deleted image's`.
- [ ] **Step 2:** `pnpm test` → fail. Implement (decode with `createImageBitmap(blob, { imageOrientation: "from-image" })`, re-encode via `OffscreenCanvas.convertToBlob`).
- [ ] **Step 3:** Load frontend-design. Build `InsertMenu.svelte` (Image → file input `accept="image/*"`; Sticky note → Task 6 hook, disabled until then). Paste: image clipboard items → `placeImage`; plain text → new text box (Task 5 hook; until then ignored). Drop: image files at the drop point (desktop).
- [ ] **Step 4:** Save drops unreferenced `assets/` entries (keep brush assets referenced by `brushes`).
- [ ] **Step 5:** Tests and `pnpm check` pass; manually insert, paste and drop in `strata-web`. Commit `feat(items): insert, paste and drop images`.

### Task 5: Text box tool and editor

**Files:**
- Create: `app/src/lib/components/TextEditor.svelte`, `app/src/lib/components/TextStyleBar.svelte`, `app/src/lib/items/editing.ts`
- Modify: `app/src/lib/ink/engine.ts` (`Tool` gains `"textbox"`; tap/drag creates; tap on a text item edits; `EngineState.editing: { page: number; id: string } | null`), `app/src/routes/+page.svelte`, `app/src/lib/components/ToolWheel.svelte` (Text box entry)
- Test: `app/src/lib/items/editing.test.ts`, `app/tests/smoke.spec.ts`

**Interfaces:**
- Produces (`editing.ts`): `DEFAULT_TEXT_STYLE: TextStyle` (`sans`, size 16, current colour, left, not bold/italic); `editorTransform(it: ItemBase, pageOrigin: [number, number], view: View): string` (CSS `matrix(...)` placing the textarea on the box, including page rotation and view rotation); `commitEdit(doc, page, id, text): void` (empty text deletes the item, same undo step as the edit session).
- Engine: `startEdit(page, id)`, `endEdit()`; one undo step per session (`doc.group` around the session's changes).

- [ ] **Step 1: Failing tests:** `editorTransform at zoom 2 rotation 0 scales by 2 and translates to the box`; `editorTransform with page rotate 90 includes the quarter turn`; `an edit session is one undo step`; `ending an edit with empty text removes the box`; `measure sets h from layoutText`.
- [ ] **Step 2:** `pnpm test` → fail. Implement. Load frontend-design for the editor and style bar (font, size, colour from the current colour, align, B, I). On Android, the bar stays above the soft keyboard (`visualViewport`). Esc / outside tap ends editing. Paste of plain text (Task 4 hook) creates a text box.
- [ ] **Step 3: Smoke test** `type a text box`: select Text box, click page, type "Hello", Esc, item exists with text "Hello"; Ctrl+Z removes it in one step.
- [ ] **Step 4:** Tests, check and Playwright pass. Commit `feat(items): text box tool and editor`.

### Task 6: Sticky notes

**Files:**
- Modify: `app/src/lib/items/builtins.ts`, `app/src/lib/ink/engine.ts` (tap without movement on a sticky toggles `open`, any tool; drags pass through), `app/src/lib/components/InsertMenu.svelte` (Sticky note enabled, colour choice)
- Test: `app/src/lib/items/sticky.test.ts`

**Interfaces:**
- Produces: `STICKY_COLORS = ["#FFE58A", "#FFB8C9", "#A8D8FF", "#B9F0B0"]`; `STICKY_ICON = 28`; `stickyHit(it, x, y): boolean` (folded: icon square; open: full box); engine treats a sticky tap as a toggle only if the pointer moved < 6 screen px and lifted within 300 ms.

- [ ] **Step 1: Failing tests:** `folded sticky hit area is the 28-unit icon`; `open sticky hit area is w×h`; `toggling open is one undo step`; `stickies ignore itemsToLayer`.
- [ ] **Step 2:** `pnpm test` → fail. Implement; inserting a sticky places it open at the view centre with 200×200 and starts editing; editing reuses Task 5 `TextEditor` (size and colour only in the bar).
- [ ] **Step 3:** Tests and check pass. Commit `feat(items): sticky notes`.

### Task 7: Lasso selects and transforms objects

**Files:**
- Modify: `app/src/lib/ink/select.ts` (`lassoPickItems`), `app/src/lib/ink/engine.ts` (`Selection` gains `items: string[]`; commit applies the affine to items; tap with lasso tool selects one object), `app/src/lib/components/SelectionOverlay.svelte` (Edit text; colour/duplicate/delete/layer cover items)
- Test: `app/src/lib/ink/select.test.ts`, `app/src/lib/items/transform.test.ts`

**Interfaces:**
- Produces (`select.ts`): `lassoPickItems(poly: number[], items: ItemBase[]): string[]` (centre or any corner inside); `applyToItem(m: Affine, it: ItemBase): Pick<ItemBase, "x" | "y" | "w" | "h" | "rot">` (uses `uniformScale(m)` and the affine's rotation); text items also scale `style.size` by the same factor.
- `SelectionAction` gains `{ kind: "editText" }`; `"color"` sets text/sticky colour; `"layer"` skips stickies.

- [ ] **Step 1: Failing tests:** `lassoPickItems picks by centre or corner`; `applyToItem: rotate 90 about origin moves (10,0) to (0,10) and adds 90 to rot`; `scale 2 doubles w, h and text size`; `transform commit of strokes plus items is one undo step`; `an unknown-kind item moves but offers no Edit text` (Review Focus 4).
- [ ] **Step 2:** `pnpm test` → fail. Implement; selection box and handles include item corners; locked/hidden layers' items are not picked.
- [ ] **Step 3:** Tests and check pass; manually lasso mixed ink and objects in `strata-web`. Commit `feat(select): lasso picks and transforms objects`.

### Task 8: Crop images

**Files:**
- Create: `app/src/lib/components/CropHandles.svelte`, `app/src/lib/items/crop.ts`
- Modify: `app/src/lib/components/SelectionOverlay.svelte` (Crop when exactly one image), `app/src/lib/ink/engine.ts` (`EngineState.cropping`)
- Test: `app/src/lib/items/crop.test.ts`

**Interfaces:**
- Produces (`crop.ts`): `cropFromEdges(it: ImageItem, natural: [number, number], edges: { l: number; t: number; r: number; b: number } /* page units inward */): Pick<ImageItem, "crop" | "x" | "y" | "w" | "h">` — keeps the visible part fixed on the page, clamps to the image, min 8 units; works for rotated items.

- [ ] **Step 1: Failing tests:** `cropping the left 25% of an unrotated image shifts x by w/8 and crop x by natural/4`; `crop on a rotated image keeps the opposite edge fixed on the page`; `crop clamps at the image edge`; `a crop is one undo step`.
- [ ] **Step 2:** `pnpm test` → fail. Implement; load frontend-design for the handles (edge bars, Done / Reset).
- [ ] **Step 3:** Tests and check pass. Commit `feat(items): crop images`.

### Task 9: Lasso to image

**Files:**
- Modify: `app/src/lib/export/pdf.ts` (`PictureReq.only` → `ids?: string[]`; callers of `only` updated), `app/src/lib/export/raster.ts`, `app/src/lib/ink/engine.ts` (`SelectionAction` `{ kind: "toImage" }`), `app/src/lib/components/SelectionOverlay.svelte` (Convert to image, strokes only)
- Create: `app/src/lib/items/toimage.ts`
- Test: `app/src/lib/items/toimage.test.ts`

**Interfaces:**
- Produces: `strokesToImage(doc, files, page, ids: string[], deps: PdfDeps): Promise<string>` — picture at 200/300 dpi (quality), transparent, clipped to the strokes' bounds; one transaction: add image item on the topmost selected stroke's layer at those bounds, delete the strokes.

- [ ] **Step 1: Failing tests** (fake `deps.picture`): `requests transparent png clipped to bounds at 200 dpi`; `new item spans the strokes' bounds`; `strokes are gone and one undo brings them back`; `item goes on the topmost layer of the selection`.
- [ ] **Step 2:** `pnpm test` → fail. Implement. Existing `only` uses (textured stroke pictures) pass `ids: [id]`.
- [ ] **Step 3:** Tests and check pass. Commit `feat(select): convert ink to an image`.

### Task 10: Raster, layered exports and thumbnails

**Files:**
- Modify: `app/src/lib/export/raster.ts` (objects per layer, stickies on top, awaits `fontsReady()` and object textures), `app/src/lib/export/layered.ts` (each layer picture includes its objects; stickies as their own top layer "Sticky notes"), `app/src/lib/doc/thumbs.ts` (objects in thumbnails)
- Test: `app/src/lib/export/layered.test.ts`, `app/src/lib/doc/thumbs.test.ts`

- [ ] **Step 1: Failing tests:** `layerPictures adds a "Sticky notes" layer when the page has stickies`; `layer pictures list objects with their layer` (fixture); `thumbnail drawing includes an image item` (2D context spy sees `drawImage` for the item).
- [ ] **Step 2:** `pnpm test` → fail. Implement.
- [ ] **Step 3:** Tests, check, Playwright pass; export `objectsFixture` as PNG and PSD and inspect. Commit `feat(export): objects in raster, layered exports and thumbnails`.

### Task 11: SVG export

**Files:** Modify `app/src/lib/export/svg.ts`, `app/src/lib/items/kinds.ts` (`ItemKind.svg?(it: Item): string`), `app/src/lib/items/builtins.ts` (`svg` for text, image, sticky). Test: `app/src/lib/export/svg.test.ts`.

- [ ] **Step 1: Failing tests:** `text box exports as <text> with one <tspan> per wrapped line`; `image exports as clipped <image> with rotate transform`; `layer order: layer-1 image, layer-1 ink, layer-2 text, layer-2 ink, sticky last` (fixture; Review Focus 1); `unknown kind exports its fallback picture`.
- [ ] **Step 2:** `pnpm test` → fail. Implement; families from `FONT_FAMILIES` with generic fallback; text escaped.
- [ ] **Step 3:** Tests and check pass. Commit `feat(export): objects in SVG`.

### Task 12: Universal PDF

**Files:** Modify `app/src/lib/export/pdf.ts` (`JobPage.objects`, assembly draws them in layer order), `app/src/lib/export/pdf.worker.ts`, `app/src/lib/items/builtins.ts` (`pdf` for text, image, sticky), `app/package.json` (`@pdf-lib/fontkit`). Test: `app/src/lib/export/pdf.test.ts`.

**Interfaces:**
- Produces: `type JobObject = { id: string; layerIndex: number; kind: "text"; lines: string[]; style: TextStyle; font: Uint8Array; x: number; y: number; w: number; h: number; rot: number } | { id; layerIndex; kind: "image"; asset: string; ext: "png" | "jpg"; crop?; x; y; w; h; rot; opacity } | { id; layerIndex: number /* Infinity for stickies */; kind: "picture"; picture: Picture; rect: [number, number, number, number] }`; `ItemKind.pdf?(it: Item, layerIndex: number): Promise<JobObject | null>` is added to `kinds.ts` (null = use a picture of `paint`); `JobObject` lives in `export/pdf.ts`. A text item whose text `covers()` fails becomes `kind: "picture"`.

- [ ] **Step 1: Failing tests:** `Universal PDF text is extractable` (pdf.js `getTextContent` finds "Hello"); `embeds only a font subset` (font file < 60 KB for "Hello"); `cropped rotated image is clipped` (content stream has `re W n` and a `cm` with the rotation); `CJK text box becomes an image XObject` (Review Focus 6); `objects are drawn in layer order with the ink` (fixture; operator order).
- [ ] **Step 2:** `pnpm test` → fail. Implement (`registerFontkit`, `embedFont(bytes, { subset: true })`).
- [ ] **Step 3:** Tests and check pass. Commit `feat(pdf): objects in Universal PDF`.

### Task 13: Strata PDF annotations and round trip

**Files:** Modify `app/src/lib/export/pdf.ts` (annotations in order with ink), `app/src/lib/pdf/strip.ts` (strip `strata:item:` too), `app/src/lib/pdf/import.ts` (restore image assets from `strata-assets/`). Test: `app/src/lib/export/pdf.test.ts`, `app/src/lib/pdf/import.test.ts`.

- [ ] **Step 1: Failing tests:** `text box writes /FreeText with /Contents and /NM strata:item:<id>`; `image writes /Stamp with an image appearance`; `sticky writes /Text with /Open matching the item and /C its colour`; `round trip restores items and image assets, and the stripped background has no strata annotations` (Review Focus 2); `saving twice does not duplicate annotations`.
- [ ] **Step 2:** `pnpm test` → fail. Implement; appearance streams reuse Task 12's drawing. Add the object annotation mapping to `FORMAT.md` "Strata PDF".
- [ ] **Step 3:** Tests and check pass. Commit `feat(pdf): objects as Strata PDF annotations`.

### Task 14: Native check, docs and release prep

**Files:** Create `app/scripts/check-phase6b.mjs`. Modify `docs/DECISIONS.md`, `docs/ARCHITECTURE.md`, `CHANGELOG.md`, version files (0.6.1), `README.md` feature list.

- [ ] **Step 1:** `check-phase6b.mjs` (CDP, as `check-phase6a.mjs`): open a note, insert an image, add a text box and a sticky, lasso-transform them, convert ink to an image, save, reopen, export Strata PDF and reopen it; assert item counts and kinds at each step. Run it against `pnpm tauri dev`; clean up files it wrote under Documents/Strata.
- [ ] **Step 2:** Run Android build and open the APK on emulator `strata36`: insert image, type in a text box with the soft keyboard (style bar visible). Revert `AndroidManifest.xml` after the build.
- [ ] **Step 3:** Load design-critique: screenshot the text editor, style bar, Insert menu, a sticky and the crop handles (desktop and emulator); fix findings.
- [ ] **Step 4:** DECISIONS entries (stacking A, one style per box + `registerItemKind`, `ItemBackend` for a later WebGPU backend, fonts and picture fallback, asset pruning). CHANGELOG 0.6.1. Bump versions.
- [ ] **Step 5:** `cargo test --workspace && pnpm test && pnpm check && pnpm exec playwright test` pass. Commit `chore: v0.6.1`; merge to `main`; tag `v0.6.1` locally. Ask the owner before pushing.
