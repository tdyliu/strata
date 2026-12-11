# Phase 10b: settings, dark theme, accessibility, onboarding, importers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dark theme with three shades, dark-page flipping, more paper colours and textures, a fuller Settings sheet, first-launch onboarding with Xournal++/Saber/Rnote import, a Pages/Canvas split new-note button, and an accessibility pass; ship as v0.10.1.

**Architecture:** Colours become role tokens defined in TS (`lib/theme/`) and written as CSS variables on `<html>`, so a shade is a token table. The renderer gets a per-page `flip` flag that routes colours through a second cached lookup and swaps multiply for screen blending. Textures are small tileable canvases generated in TS (plan ruling: the spec said shader noise; a generated tile gives the same no-assets, no-cost-at-rest result and lets exports draw identical paper), shared by the renderer (REPEAT-sampled texture) and every exporter. Importers sit in a new registry mirroring `export/registry.ts`; `tabs.openPaths` dispatches through it.

**Tech Stack:** Svelte 5 + TS, WebGL2 renderer (`ink/renderer.ts`), Yjs `NoteDoc`, Tauri 2 (Rust `src-tauri/src/lib.rs`, `library.rs`), vitest, `DecompressionStream` for gzip, `DOMParser` for XML. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-10-phase-10b-polish-design.md`

## Global Constraints

- No new npm or cargo dependencies (gzip: `DecompressionStream("gzip")`; XML: `DOMParser`; BSON: hand-written reader).
- No file format version bump: `Setup` gains only the optional `texture?: string`; old versions ignore it via `pick` in `doc/paper.ts`.
- Stored and exported colours never change because of theme or dark pages. Only on-screen drawing (canvas, thumbnails, overview) flips.
- Flip applies only when theme is dark AND pref `darkPages` is on AND the page's paper is exactly `#FFFFFF` with no texture.
- Images, PDF page backgrounds, PDF marks and sticky colours never flip. Multiply-blend strokes keep their colour and draw with screen blend on flipped pages.
- All three dark shades and light pass WCAG AA: 4.5:1 for `--graphite`/`--slate` text on `--paper` and `--film`, 3:1 for `--strata` and `--rule`-bounded controls.
- Every new built-in goes behind a registry (shades, paper textures, importers), per docs/DECISIONS.md.
- Visual style stays minimal: reuse existing classes and tokens; no new visual direction.
- Perf: `app/scripts/perf-10k.mjs` p95 pan/zoom within 10% of 8.4 ms with dark theme and flipped pages.
- Bash heredocs mangle "…" and "→": write such text with Write/Edit. Many files are CRLF: match both when scripting edits.
- Ask before pushing `main` or the tag.

## Review Focus

1. **Theme set before first paint.** A dark user launching the app must not see a light flash: the pre-paint script reads `localStorage["strata.library"]` before Svelte mounts. Test in Task 1.
2. **Highlighter over text on a flipped page.** Yellow highlighter over black text on "None" paper in dark: highlight stays yellow, text stays readable (screen blend). Test in Task 4 (blend selection unit) and the native check (pixel sample).
3. **Exports while dark.** PDF/PNG/SVG exported with dark theme and flip on must draw the real colours. Test in Task 6.
4. **Corrupt or foreign import files.** A truncated `.xopp`, a non-BSON `.sbn2`, or an `.rnote` from a newer Rnote version must show "Couldn't import <name>: <reason>" and open nothing, never a half-empty tab. Tests in Tasks 9–11.
5. **Replace on a same-name note that is open in another tab.** Replacing must not leave a tab pointing at a file now in the Bin: the open tab is told (existing "file moved" path) or replace falls back to a new name. Test in Task 7.

---

## File map

| File | Role |
|---|---|
| `src/lib/theme/tokens.ts` (new) | Token tables: `LIGHT`, shade registry (`dim`, `dark`, `black`), `contrast()` |
| `src/lib/theme/apply.ts` (new) | `applyTheme(prefs)`, System listener, `isDark()` store |
| `src/app.html` | Inline pre-paint script |
| `src/lib/doc/library.svelte.ts` | New prefs |
| `src/lib/components/Settings.svelte` | Appearance, Storage additions, Show welcome again |
| `src/lib/doc/paper.ts` | Colours list, `texture` field |
| `src/lib/doc/textures.ts` (new) | Texture registry + `textureTile(id): HTMLCanvasElement` |
| `src/lib/ink/flip.ts` (new) | `flipInk(hex)` |
| `src/lib/ink/renderer.ts` | `PageDraw.flip`, `PageDraw.texture`, rgbFlipped, screen blend, texture sampling |
| `src/lib/doc/thumbs.ts` | Thumbnails follow flip + texture |
| `src/lib/export/pdf.ts`, `raster.ts`, `svg.ts` | Texture backgrounds |
| `src-tauri/src/lib.rs` | `new_note_path(..., replace)` |
| `src/lib/import/registry.ts`, `builtins.ts`, `xopp.ts`, `saber.ts`, `bson.ts`, `rnote.ts`, `map.ts` (new) | Importers |
| `src/lib/doc/tabs.svelte.ts` | `openPaths` via registry; `newNote(folder, kind)` |
| `src/lib/components/Welcome.svelte` (new) | Onboarding |
| `src/lib/components/NewNoteButton.svelte` (new) | Split button |
| `src/lib/doc/note.ts` | `toCanvas()`, `toPages()` |
| `src/lib/components/PageManager.svelte` | Swatches, textures, dark switch, Convert |
| `app/scripts/check-phase10b.mjs` (new) | Native check |

---

### Task 1: Theme tokens and dark shades

**Files:**
- Create: `src/lib/theme/tokens.ts`, `src/lib/theme/apply.ts`, `src/lib/theme/tokens.test.ts`
- Modify: `src/app.html`, `src/lib/doc/library.svelte.ts` (Prefs), every `.svelte`/`.css` with hard-coded chrome colours, `docs/DESIGN.md`

**Interfaces:**
- Produces:
  - `type TokenSet = Record<"paper"|"graphite"|"slate"|"film"|"rule"|"strata"|"on-strata"|"danger"|"desk", string>`
  - `LIGHT: TokenSet`; `registerShade(id: string, label: string, t: TokenSet)`; `shades(): {id,label,tokens}[]`; built-ins `dim`, `dark`, `black`
  - `contrast(a: string, b: string): number` (WCAG ratio; `film` may be `rgb(r g b / a)`, composite over `paper` first)
  - `applyTheme(p: { theme: "light"|"dark"|"system"; darkShade: string }): void` sets `html[data-theme]`, `html[data-shade]` and each `--token` inline
  - `theme.dark: boolean` ($state, true when resolved dark), `theme.tokens: TokenSet`
  - Prefs: `theme: "light"|"dark"|"system"` (default `"system"`), `darkShade: string` (default `"dark"`), `darkPages: boolean` (default `true`)

- [ ] **Step 1: Write failing tests** in `tokens.test.ts`:
  - `it("every shade passes AA", ...)` loops `[LIGHT, ...shades().map(s => s.tokens)]`: `contrast(graphite, paper) >= 4.5`, `contrast(slate, paper) >= 4.5`, `contrast(slate, film) >= 4.5`, `contrast(strata, paper) >= 3`, `contrast(on-strata, strata) >= 4.5`.
  - `it("black shade is true black", ...)`: `shades().find(s => s.id === "black")!.tokens.paper === "#000000"`.
  - `it("light keeps DESIGN.md values", ...)`: `LIGHT.paper === "#F6F7F4"`, `LIGHT.graphite === "#22282A"`, `LIGHT.strata === "#1F6E78"`.
- [ ] **Step 2:** `pnpm vitest run src/lib/theme` → FAIL (module missing).
- [ ] **Step 3: Implement `tokens.ts` and `apply.ts`.** Dark values: Dark ≈ graphite ground (`paper` near `#1B2022`), Dim lighter slate (`paper` near `#2A3134`), Black `#000000` with `film` near-black glass. `strata` lightened per shade to keep 3:1. System listens to `matchMedia("(prefers-color-scheme: dark)")` change events.
- [ ] **Step 4:** Tests PASS.
- [ ] **Step 5: Pre-paint.** In `app.html` `<head>`, an inline script: parse `localStorage["strata.library"]`, resolve theme (system → `matchMedia`), set `data-theme` and `style.background` to that shade's `paper` (inline literal of the three dark papers and light). Svelte's `applyTheme` takes over on mount (called from `LibraryStore` constructor and in `setPref` for `theme`/`darkShade`). Native chrome follows: desktop `getCurrentWindow().setTheme(dark ? "dark" : "light")` (null for system); Android status/navigation bar colour from `paper` if the existing plugin exposes it, else log in the ledger as deferred.
- [ ] **Step 6: Replace hard-coded chrome colours.** `rg -n "#[0-9a-fA-F]{3,8}\b|rgba?\(" src --glob "*.{svelte,css}"`; turn each chrome colour into `var(--token)` (add `--danger`, `--on-strata`, `--desk` where needed). Leave content colours (ink, paper and folder swatches, brush samples) literal. Expected afterwards: remaining matches are only content colours; list them in the commit message body.
- [ ] **Step 7:** `pnpm check && pnpm vitest run` → 0 errors, all pass.
- [ ] **Step 8:** Update `docs/DESIGN.md` token table with Dim / Dark / Black columns; replace "Dark theme arrives in phase 10" line.
- [ ] **Step 9: Commit** `feat(theme): role tokens, dark shades (dim, dark, black), no light flash`

### Task 2: Settings: Appearance and Storage

**Files:**
- Modify: `src/lib/components/Settings.svelte`, `src/lib/components/Library.svelte:48-60,245-255` (remove startup radios), `src/lib/doc/library.svelte.ts`

**Interfaces:**
- Consumes: Task 1 prefs, `shades()`.
- Produces prefs: `newKind: "pages"|"canvas"` (default `"pages"`), `sameName: "rename"|"replace"` (default `"rename"`), `welcomed: boolean` (default `false`; `migratePrefs` sets `true` when any saved prefs already exist, so upgraders skip onboarding). Event: Settings calls `onwelcome()` prop for "Show welcome again".

- [ ] **Step 1: Failing test** in `doc/prefs.test.ts` (create if absent): `migratePrefs({ sort: "name" }).welcomed === true`; `migratePrefs({}).welcomed === undefined`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement in `migratePrefs`: if `raw` has any key and `welcomed` is absent, set `welcomed: true`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: UI.** Appearance section first: Theme radios (Light / Dark / Match system), Dark shade radios (from `shades()`, disabled-looking but still selectable when theme is light), checkbox "Adjust page colour for dark theme" (`darkPages`). Storage gains fieldsets "On startup" (moved radios), "New notes are" (Pages / Canvas), "When a new note's name is taken" (Pick a new name / Replace the existing note, moved to the Bin). Bottom: button "Show welcome again".
- [ ] **Step 6:** `pnpm check` → 0 errors.
- [ ] **Step 7: Commit** `feat(settings): appearance, startup, new-note kind, same-name choice`

### Task 3: Paper colours and textures (model + Page setup)

**Files:**
- Create: `src/lib/doc/textures.ts`, `src/lib/doc/textures.test.ts`
- Modify: `src/lib/doc/paper.ts`, `src/lib/doc/paper.test.ts`, `src/lib/components/PageManager.svelte:285-300`

**Interfaces:**
- Produces:
  - `PAPER_COLORS`: `[["#FFFFFF","None"],["#FAF8F3","Off-white"],["#F6F7F4","Drafting film"],["#F4EEDC","Cream"],["#FBF3C4","Legal yellow"],["#E3EEF7","Pale blue"],["#E5F1E4","Pale green"],["#F8E6EA","Pink"],["#E6E8E8","Grey"],["#D8C3A5","Kraft brown"],["#22282A","Dark"]]` (hexes may be tuned, names fixed)
  - `Setup.texture?: string`; `Bg`/page record gains `texture?: string` the same way `color` is per page
  - `interface PaperTexture { id: string; label: string; tint: string; paint(ctx: CanvasRenderingContext2D, size: number, rng: () => number): void }`
  - `registerTexture(t)`, `textures(): PaperTexture[]`, `textureTile(id: string): HTMLCanvasElement | OffscreenCanvas` (512×512, tileable, cached per id)
  - Built-ins: `crumpled`, `kraft`, `recycled`, `parchment`, `linen`
  - `isFlippable(color: string, texture?: string): boolean` = `color.toUpperCase() === "#FFFFFF" && !texture`

- [ ] **Step 1: Failing tests:**
  - `paper.test.ts`: `normalizeSetup({ ...DEFAULT_SETUP, texture: "crumpled" }).texture === "crumpled"`; `normalizeSetup({ ...DEFAULT_SETUP, texture: 5 }).texture === undefined`; `PAPER_COLORS[0][1] === "None"`.
  - `textures.test.ts`: `textures().map(t => t.id)` equals the five ids; `isFlippable("#ffffff")` true, `isFlippable("#FFFFFF", "linen")` false, `isFlippable("#F4EEDC")` false; tile tileability: paint with a fixed rng and check column 0 and column 511 pixel rows differ by < 12 per channel on average (use `OffscreenCanvas` if vitest env has it, else skip with `it.skipIf`).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Textures are value noise wrapped on the tile (sample coordinates mod size) over the tint: crumpled = large soft creases (low-frequency ridged noise, light and shadow), kraft = brown tint + short fibres, recycled = off-white + sparse specks, parchment = warm blotches, linen = fine cross-hatch. Seeded RNG so tiles are identical every run.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Page setup UI.** Colour row from `PAPER_COLORS` (None shows a diagonal slash), texture row from `textures()` (swatch = the tile scaled down), then a switch "Adjust for dark theme" bound to `darkPages` (same pref as Settings). Picking a colour clears `texture`; picking a texture sets `color` to its `tint`. Rename the legend "Paper".
- [ ] **Step 6:** `pnpm check && pnpm vitest run src/lib/doc` → pass.
- [ ] **Step 7: Commit** `feat(paper): more colours, textures, dark-page switch in page setup`

### Task 4: Renderer: flipped pages

**Files:**
- Create: `src/lib/ink/flip.ts`, `src/lib/ink/flip.test.ts`
- Modify: `src/lib/ink/renderer.ts:44-54,787-788,1050-1056,1091-1099`, the code that builds `PageDraw` (engine/Workspace), `src/lib/doc/thumbs.ts`

**Interfaces:**
- Consumes: `theme.dark`, prefs `darkPages`, `isFlippable`, `theme.tokens.paper`.
- Produces: `flipInk(hex: string): string`; `PageDraw.flip?: boolean`; `blendFor(blend: "normal"|"multiply", flip: boolean, groupStart: boolean): [src: GLenum-name, dst: GLenum-name]` exported for test; `Renderer.setDarkPaper(hex: string)`; engine method `setFlip(on: boolean)` that redraws all visible pages and drops thumbnail cache.

- [ ] **Step 1: Failing tests** in `flip.test.ts`:
  - `flipInk("#000000") === "#ffffff"`; `flipInk("#ffffff") === "#000000"`.
  - `flipInk("#1E3A8A")` has hue within 2° of the input's and HSL lightness ≥ 0.6.
  - `flipInk("#808080")` lightness within 0.02 of 0.5.
  - `blendFor("multiply", false, false)` → `["DST_COLOR","ONE_MINUS_SRC_ALPHA"]`; `blendFor("multiply", true, false)` → `["ONE","ONE_MINUS_SRC_COLOR"]` (screen); `blendFor("normal", true, false)` → `["ONE","ONE_MINUS_SRC_ALPHA"]`; `blendFor("multiply", true, true)` → normal pair (translucent group start, as today).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `flipInk` as HSL lightness inversion L' = 1 − L, hue and saturation kept. Implement `blendFor` and use it at renderer `:1053-1055`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Wire the renderer.** `private flipped = new Map<string, number[]>()` cache; `rgbFor(hex, flip)` returns `this.rgb(flipInk(hex))` cached. In `drawPage`, when `pg.flip`: `uPaper` = dark paper, `uInk` = `ruleColor(darkPaper)`. Stroke colour at `:1022` uses `rgbFor(it.color, flip)` and the multiply branch uses screen. Marks (`:819`) and image/PDF bg unchanged. Where pages are assembled into `PageDraw`, set `flip = theme.dark && prefs.darkPages && isFlippable(color, texture)`. Desk/backdrop uses `--desk` token.
- [ ] **Step 6:** Thumbnails (`thumbs.ts`) draw with the same flip rule; changing theme, shade or `darkPages` calls engine `setFlip` and invalidates thumbnails. Export code paths must not read `flip` (they build their own drawing; verify none import `theme`).
- [ ] **Step 7:** `pnpm check && pnpm vitest run` → pass.
- [ ] **Step 8: Commit** `feat(render): dark pages flip None paper and ink; highlighters screen`

### Task 5: Renderer: textures

**Files:**
- Modify: `src/lib/ink/renderer.ts` (page shader + `drawPage`), `src/lib/doc/thumbs.ts`, overview picture code

**Interfaces:**
- Consumes: `textureTile(id)`, `PageDraw.texture?: string`.
- Produces: `PageDraw.texture?: string`; renderer uploads each tile once to a `REPEAT` texture keyed by id (`Map<string, WebGLTexture>`), freed on context loss like other textures.

- [ ] **Step 1:** Page fragment shader: new `uniform sampler2D uTex; uniform float uHasTex; uniform float uTexScale;` — when `uHasTex > 0`, paper colour = `texture(uTex, worldPos / 512.0).rgb` (world units, so the pattern scales with zoom like paper does), ruling drawn on top as now.
- [ ] **Step 2:** Pass `texture` through where `PageDraw` is built; textured pages are never flipped (Task 3 `isFlippable`).
- [ ] **Step 3:** Thumbnails and overview: fill page rect with `ctx.createPattern(textureTile(id), "repeat")` scaled to match world units.
- [ ] **Step 4:** Run `node app/scripts/perf-10k.mjs` against a release build with a crumpled page set (procedure in memory/ARCHITECTURE "Performance pass"). Expected: p95 pan/zoom ≤ 9.3 ms.
- [ ] **Step 5:** `pnpm check && pnpm vitest run` → pass.
- [ ] **Step 6: Commit** `feat(render): paper textures`

### Task 6: Exports: textures and real colours

**Files:**
- Modify: `src/lib/export/pdf.ts`, `pdf.worker.ts`, `raster.ts`, `svg.ts`; tests `pdf.test.ts`, `svg.test.ts`

**Interfaces:**
- Consumes: `textureTile`, `Setup.texture`/page `texture`.

- [ ] **Step 1: Failing tests:**
  - `svg.test.ts`: a page with `texture: "linen"` exports SVG containing `<pattern` and an `<image href="data:image/png;base64,`.
  - `svg.test.ts`: with `theme.dark = true` and `darkPages = true` set in the test, a `#000000` stroke on a `#FFFFFF` page exports `fill="#000000"` (or stroke attr per current exporter) and page rect `#FFFFFF`.
  - `pdf.test.ts`: a textured page's PDF has one more image XObject than the same page untextured.
- [ ] **Step 2:** Run → FAIL (first and third).
- [ ] **Step 3:** Implement: PDF embeds the tile PNG once per texture and tiles it across the page (pdf-lib `drawImage` in a grid clipped to the page; the worker receives tile PNG bytes, since it has no DOM). Raster draws a pattern. SVG uses `<pattern>` with the tile as data URL.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(export): textures in PDF, image and SVG exports`

### Task 7: Same-name: replace

**Files:**
- Modify: `src-tauri/src/lib.rs:311-320,322+` (and its tests), `src/lib/doc/io.ts` (`newNotePath`), `src/lib/doc/tabs.svelte.ts:375`

**Interfaces:**
- Produces: Rust `new_note_path(app, title, folder, replace: Option<bool>)`; when `replace` and `<title>.strata` exists, call `library::trash(&root, &[that path])` and return that path. TS `io.newNotePath(title, folder, replace = false)`.

- [ ] **Step 1: Failing Rust test** `note_path_replace_trashes_existing`: create `Trip.strata`, call the inner fn with replace → returns `.../Trip.strata`, the old file is in the trash list, folder has no `Trip 2.strata`.
- [ ] **Step 2:** `cargo test -p strata note_path_replace` → FAIL.
- [ ] **Step 3:** Factor the command body into `fn note_path(root, title, folder, replace) -> Result<PathBuf>` and implement.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Review Focus 5.** In `tabs.svelte.ts` save path: if `prefs.sameName === "replace"` and another open tab has `path === free path candidate`, use rename instead (do not trash a file an open tab owns). Vitest in `tabs` tests if a harness exists for `save`; otherwise cover in the native check (Task 14) and note it in the ledger.
- [ ] **Step 6:** `cargo clippy -- -D warnings && cargo fmt --check && pnpm check` → clean.
- [ ] **Step 7: Commit** `feat(library): same-name notes can replace (old one goes to the Bin)`

### Task 8: Importer registry (with PDF and .strata)

**Files:**
- Create: `src/lib/import/registry.ts`, `src/lib/import/builtins.ts`, `src/lib/import/registry.test.ts`, `src/lib/import/map.ts`
- Modify: `src/lib/doc/tabs.svelte.ts:270-294`

**Interfaces:**
- Produces:
  - `interface Importer { id: string; label: string; exts: string[]; run(bytes: Uint8Array, name: string, ctx: { template: string; password?: string }): Promise<Imported> }` (`Imported` from `pdf/import.ts`)
  - `registerImporter(i)`, `importers()`, `importerFor(path: string): Importer | null`, `IMPORT_EXTS: string[]` (for pickers)
  - `map.ts` helpers used by Tasks 9–11: `pageFor(doc, i, size: [number,number], color: string, template: string)`, `strokeFrom(o: { points: [x,y,p][]; color: string; width: number; tool: "pen"|"highlighter"|"pencil"; layer?: string }): StrokeFields-ready object`, `widthsToPressure(widths: number[]): { size: number; pressures: number[] }` (size = max width; pressure = w / max)
  - `ImportReport { skipped: number; notes: string[] }` merged into `Imported.notice` as "Imported N pages; skipped M items Strata can't show yet".
- `.strata` and `.pdf` stay on today's code paths but are registered (`exts: ["strata"]` opens as a note; `["pdf"]` wraps `pdfToNote`), so `openPaths` asks `importerFor` first for foreign formats and falls back to today's flow.

- [ ] **Step 1: Failing tests:** `importerFor("a/B.XOPP")?.id === "xopp"` (after Task 9 registers; here register a fake `{id:"fake", exts:["fake"]}`), `importerFor("x.txt") === null`, `widthsToPressure([1,2,4])` → `{ size: 4, pressures: [0.25, 0.5, 1] }`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Imported foreign notes open as new unsaved tabs titled from the file name, saved into the notes folder root on first autosave (same as a new note).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** `openPaths`: for a registered foreign importer, `readBytes` → `run` → `this.add(doc, { title })`; on throw set `t.error = "Couldn't import <name>: <message>"` without creating an empty tab (reuse the active tab's error slot only if a tab exists, else a toast/notice).
- [ ] **Step 6: Commit** `feat(import): importer registry`

### Task 9: Xournal++ importer

**Files:**
- Create: `src/lib/import/xopp.ts`, `src/lib/import/xopp.test.ts`, `src/lib/import/fixtures/` (tiny `.xopp` built in-test)

**Interfaces:**
- Consumes: Task 8 registry and `map.ts`.
- Format: gzip XML `<xournal><page width height><background type="solid" color="#ffffffff" style="plain|lined|ruled|graph|dotted"/><layer><stroke tool="pen|highlighter" color="#RRGGBBAA" width="w0 w1 w2 …">x0 y0 x1 y1 …</stroke><text font size x y color>…</text><image left top right bottom>base64 png</image></layer></page></xournal>`. Units are PostScript points; Strata world units are CSS px: scale ×(96/72).
- Mapping: style plain→blank, lined/ruled→lined, graph→grid, dotted→dots; `background type="pdf"` → blank page + report note "page N used a separate PDF"; one width value = constant pressure 1; highlighter → highlighter brush keeping colour (alpha dropped); text → text item; image → image item (bytes into `files`).

- [ ] **Step 1: Failing tests** (build XML string in test, gzip with `CompressionStream("gzip")`):
  - two pages, sizes 595.27×841.89 → Strata page size ≈ [793.7, 1122.5] (±0.5).
  - first page `style="lined"` → template `lined`; background `#ffffffff` → color `#FFFFFF`.
  - stroke with widths `"2 1 2 4"` → pressures `[0.25, 0.5, 1]` for 3 points (first width is the base width per Xournal++; per-point widths follow), size scaled ×96/72.
  - highlighter stroke → brush `highlighter`.
  - `<background type="pdf"/>` → `notice` contains "separate PDF".
  - `<teximage>` unknown element → `notice` contains "skipped 1".
  - truncated gzip → `run` rejects with message containing "xopp".
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement with `DecompressionStream("gzip")` and `DOMParser("application/xml")` (reject on `parsererror`).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(import): Xournal++ .xopp`

### Task 10: Saber importer

**Files:**
- Create: `src/lib/import/bson.ts`, `bson.test.ts`, `saber.ts`, `saber.test.ts`

**Interfaces:**
- Produces: `readBson(bytes: Uint8Array): Record<string, unknown>` supporting double, string, document, array, binary, bool, null, int32, int64 (as number).
- Saber `.sbn2` = BSON document: `v` version, `w`,`h` page defaults, `b` background colour (ARGB int), `p` pattern, `z` pages: `[{ w, h, s: strokes[{ p: points (binary, Float32 x,y,pressure triples) | [{x,y,p}], c: ARGB int, i: tool index or "pen"/"highlighter", s: size }], i: images, q: quill }]`. Field names vary by Saber version: map by checking both the short key and the long name; unknown keys are counted as skipped.
- Builder note: confirm keys against Saber's open-source `editor_core_info.dart` / `stroke.dart` before writing the mapping; record the version checked in the ledger.

- [ ] **Step 1: Failing tests:** `readBson` round-trips a hand-built buffer with each supported type; a Saber doc built in-test with one page and one stroke imports 1 page, 1 stroke with the right colour (ARGB `0xFF1E3A8A` → `#1E3A8A`); non-BSON bytes → rejects with "sbn2".
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(import): Saber .sbn2`

### Task 11: Rnote importer

**Files:**
- Create: `src/lib/import/rnote.ts`, `rnote.test.ts`

**Interfaces:**
- Format: gzip JSON `{ version, data: { engine_snapshot: { document: { format: { width, height, ... }, layout: "fixed-size"|"continuous-vertical"|"infinite", background: { color, pattern } }, stroke_components: [ { value: { brushstroke: { path: { start, seg: [...] } , style: { smooth|rough|textured: { stroke_width, stroke_color } } } } | { shapestroke } | { textstroke } | { bitmapimage } } ] } } }`. Builder: confirm against Rnote's `rnote-engine` serde structs, record version in the ledger; reject `version` major newer than checked with "made by a newer Rnote".
- Mapping: `fixed-size` → Pages with format size; `continuous-vertical` → `endless`; `infinite` → Canvas (`infinite`). Brushstroke → pen (pressure from per-element pressure), shapestroke → ink polyline, textstroke → text item, bitmapimage → image item.

- [ ] **Step 1: Failing tests:** in-test JSON: one brushstroke with 3 elements → 1 stroke, 3 points, colour `#000000`; `layout: "infinite"` → setup.paper `infinite`; `continuous-vertical` → `endless`; newer major version → rejects "newer Rnote"; bad gzip → rejects "rnote".
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(import): Rnote .rnote`

### Task 12: Onboarding and library Import

**Files:**
- Create: `src/lib/components/Welcome.svelte`, `src/lib/import/guides.ts`
- Modify: `src/lib/Workspace.svelte` (show on `!prefs.welcomed && native && !collabGuest`), `src/lib/components/Library.svelte` (Import menu item), `Settings.svelte` (`onwelcome`)

**Interfaces:**
- Consumes: `IMPORT_EXTS`, `tabs.openPaths`, prefs `welcomed`.
- Produces: `GUIDES: { app: "GoodNotes"|"Samsung Notes"|"OneNote"|"Notability"; steps: [string, string, string] }[]` (copy, kept short; plugin-extendable array export).

Copy (exact):
- Title: "Welcome to Strata"
- Line: "Bring notes from another app, or start fresh."
- Button: "Import files"
- Row heading: "From another app"
- Skip: "Skip"
- Guide steps:
  - GoodNotes: "Open the notebook in GoodNotes." / "Tap Share, then Export, and choose PDF." / "Come back here and tap Import files."
  - Samsung Notes: "Open the note in Samsung Notes." / "Tap More, then Save as file, and choose PDF." / "Come back here and tap Import files."
  - OneNote: "Open the page or section in OneNote." / "Choose File, then Export, and pick PDF." / "Come back here and tap Import files."
  - Notability: "Open the note in Notability." / "Tap Share, choose PDF, and save it." / "Come back here and tap Import files."

- [ ] **Step 1:** Build `Welcome.svelte`: modal over the library, Skip first in DOM and focus order, top right; Escape = Skip; Import opens the picker filtered to `IMPORT_EXTS` (multi); guides expand inline (no second dialog). Import or Skip sets `welcomed = true`. Import result notice shows in the library.
- [ ] **Step 2:** Library options menu gains "Import…" using the same picker.
- [ ] **Step 3:** `pnpm check` → clean.
- [ ] **Step 4: Commit** `feat(onboarding): welcome screen with import and skip`

### Task 13: New-note split button, Pages/Canvas, Convert

**Files:**
- Create: `src/lib/components/NewNoteButton.svelte`, add tests to `src/lib/doc/note.test.ts`
- Modify: `src/lib/doc/tabs.svelte.ts:265`, `src/lib/components/Library.svelte:314`, `src/lib/components/TabStrip.svelte:66`, `src/lib/doc/note.ts`, `src/lib/components/PageManager.svelte`, `src/lib/Workspace.svelte:398,467`

**Interfaces:**
- Produces:
  - `tabs.newNote(folder: string | null = null, kind?: "pages"|"canvas"): Tab` — `kind` defaults to `prefs.newKind`; canvas → `NoteDoc.create({ ...template, paper: "infinite" })`.
  - `NoteDoc.toCanvas(): { ok: true } | { ok: false; reason: string }` — blocked when any page has a PDF or image bg (reason "This note has PDF or picture pages."); moves all strokes and items onto page 0 at their stacked positions (y offset = sum of previous page heights + gaps the layout uses), sets paper `infinite`; one `group()` = one undo step.
  - `NoteDoc.toPages(): void` — Canvas → one `custom` page sized to the union bbox of strokes and items plus 48 px margin each side (min A4), content translated so bbox min = margin; one undo step.
  - `NewNoteButton` props `{ folder?: string | null; onnew(kind: "pages"|"canvas"): void }`: main button = `onnew(prefs.newKind)`; arrow button (aria-label "More new note options", aria-haspopup="menu") or 500 ms hold (match tool wheel hold if one is defined) opens menu Pages / Canvas; Alt+ArrowDown on main opens it.

- [ ] **Step 1: Failing tests** in `note.test.ts`:
  - two A4 pages with one stroke each → `toCanvas()` ok; one page left, paper `infinite`, second stroke's min y ≥ first page height.
  - page with PDF bg → `toCanvas()` returns `{ ok: false }` and doc unchanged.
  - canvas with strokes spanning x −100..900, y 50..2000 → `toPages()` page size w ≥ 1096, h ≥ 2046; no stroke point outside the page.
  - each conversion undone by one `undo()` restores original page count.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `toCanvas`, `toPages`, `newNote(kind)`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Build `NewNoteButton` and use it in Library and TabStrip; Ctrl+N uses default kind, Ctrl+Shift+N = the other kind (add to command list at Workspace `:467`). Page manager gets "Convert to Canvas" / "Convert to Pages", showing the blocked reason inline.
- [ ] **Step 6:** `pnpm check && pnpm vitest run` → pass.
- [ ] **Step 7: Commit** `feat(notes): new-note split button, Pages or Canvas, convert`

### Task 14: Accessibility, critique, native check, release prep

**Files:**
- Create: `app/scripts/check-phase10b.mjs`
- Modify: findings across components; `CHANGELOG.md`; `docs/ARCHITECTURE.md`; ledger `.superpowers/sdd/2026-12-10-phase-10b-polish/progress.md`

- [ ] **Step 1: Native check script** (pattern of `check-phase8.mjs`, CDP on 9222): (a) set theme dark via prefs, reload, assert first `html` `data-theme` is `dark` before Svelte mount (read from `document.documentElement` at `Page.domContentEventFired`); (b) open a note with a `#000000` pen stroke and yellow highlighter over it on `#FFFFFF`, capture `Page.captureScreenshot`, sample: stroke pixel lightness > 0.8, highlighter pixel hue ≈ yellow, text under highlighter lightness > 0.6; (c) export PDF of that note and assert via pdf.js render that the stroke pixel is dark; (d) import a generated `.xopp` via `open-paths` event and assert stroke count; (e) Review Focus 5: two tabs, same title, sameName=replace → open tab's file not trashed.
- [ ] **Step 2:** Run it: `node app/scripts/check-phase10b.mjs` → all checks print OK.
- [ ] **Step 3:** Run the accessibility-review skill on library, note (rail, picker, wheel, layers), page manager, settings, export sheet, welcome, collab and sync sheets, in light and each dark shade, desktop and emulator `strata36`. Log findings in the ledger.
- [ ] **Step 4:** Fix findings (contrast, focus order/visibility, names, 44 px targets, reduced motion, `aria-live` for save/sync/import results). Visual-direction findings go to the ledger as "final redo".
- [ ] **Step 5:** Run design-critique on the same screens; fix non-visual-direction items.
- [ ] **Step 6:** Perf: `perf-10k.mjs` dark + flipped → p95 ≤ 9.3 ms; record in ARCHITECTURE.md.
- [ ] **Step 7:** Full suite: `pnpm check && pnpm vitest run && cargo clippy -- -D warnings && cargo fmt --check && cargo test` → all green.
- [ ] **Step 8:** CHANGELOG v0.10.1 entry; bump versions (package.json, Cargo.toml, tauri.conf.json); commit `docs: phase 10b; v0.10.1`; merge to main, tag v0.10.1 locally. Ask the owner before pushing.
