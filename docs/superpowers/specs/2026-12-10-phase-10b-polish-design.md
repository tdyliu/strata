# Phase 10b: settings, dark theme, accessibility, onboarding (v0.10.1)

Status: design, 2026-12-10. Follows phase 10a (v0.10.0). WebGPU gets its own small phase after this one; the frontend redo is the final phase.

## Intent

Finish the spec's phase 10 polish items (settings, light/dark theming, accessibility, onboarding) and fold in two earlier owner requests: Pages vs Canvas for new notes, and moving the startup option into Settings. Keep every new screen **visually minimal**: the whole frontend gets redone at the end of the project, so this phase builds working structure and correct tokens, not a new look.

## Goals

1. **Dark theme** for all chrome (Light / Dark / System), done as a palette swap over role-named tokens.
2. **Dark pages**: an "Adjust for dark theme" switch that flips "None" paper and its ink while the app is dark, for display only.
3. **Paper colours like Samsung Notes**: a "None" swatch plus a few soft colours; the dark switch sits with them in Page setup.
4. **Settings** gains Appearance, Startup, same-name files, and "Show welcome again".
5. **Onboarding**: a first-launch welcome screen with import options and an always-visible Skip.
6. **Import from other apps**: native, editable import of Xournal++ (`.xopp`), Saber (`.sbn2`) and Rnote (`.rnote`); export-as-PDF guides for GoodNotes, Samsung Notes, OneNote and Notability.
7. **Pages or Canvas**: new-note button makes the default kind (Pages); an arrow or press-and-hold offers both; Convert between them.
8. **Accessibility**: WCAG 2.1 AA audit in both themes on desktop and the Android emulator, with findings fixed.

## Non-goals

- No visual redesign (type, layout, icons stay as they are; that is the final phase).
- No native OneNote `.one` import (possible later phase) and no readers for closed formats (GoodNotes, Notability, Samsung Notes); those could come later as importer plugins.
- No per-note dark-pages setting: the switch is global.
- No file format version bump (setup gains one optional field, `texture`, that old versions ignore).

## Anti-goals (failure even if it works)

- Dark pages changing what is stored or exported: a PDF made at night must print exactly the colours chosen.
- Dark pages making highlighters invisible or muddy.
- Onboarding that blocks someone who wants to start writing: Skip must be one tap from first paint.
- A perf regression from the colour remap (owner cares about weak devices; 10a numbers must hold).

## Constraints and current state

- Settings sheet exists: `app/src/lib/components/Settings.svelte` (Display, Input, Storage, Collaboration, Sync, Updates), prefs via `store.setPref`.
- Startup option (`StartView = "resume" | "home" | "new"`, `doc/library.svelte.ts:8`) lives in the library options menu.
- Same-name behaviour is only incremental naming (`free_name` in `app/src-tauri/src/lib.rs`).
- Tokens in `docs/DESIGN.md` are role-named (`--paper`, `--graphite`, `--slate`, `--film`, `--rule`, `--strata`), but components hold ~150 hard-coded colours against ~600 token uses.
- Paper colour is a plain hex in the note's setup (`doc/paper.ts`, `PAPER_COLORS`: White, Drafting film, Cream, Dark). Ruling colour adapts (`doc/templates.ts:47`).
- The renderer resolves every colour through one cached `rgb(hex)` (`ink/renderer.ts:1092`); paper at `:787`, ruling at `:788`, PDF marks at `:819`, strokes at `:1022`.
- Marker and highlighter brushes use `blend: "multiply"` (`brush/def.ts:38`).
- There is an exporter registry (`export/registry.ts`) but no importer registry: PDF and `.strata` open by extension through `tabs.openPaths`.
- Plugin principle (docs/DECISIONS.md): every built-in sits behind a registry a plugin could use.
- Infinite paper exists (`paper: "infinite"`); "endless scroll" counts as Pages.

## Approaches considered

**Dark theme vs. the page**, three options:
1. Chrome only, pages unchanged. Cheapest, but notes glare at night.
2. **Chosen:** chrome plus a display-time flip of light pages and their ink. Exports unaffected.
3. New notes default to dark paper. Exports come out dark.

The owner refined option 2 to the Samsung Notes model: only the "None" paper flips; chosen colours never do.

**Import from other apps**, three options:
- **A (chosen):** native import for open formats (Xournal++, Saber, Rnote) plus PDF-route guides for closed apps. Reliable, fits one phase, all behind an importer registry.
- B: A plus native OneNote. Roughly doubles the phase; deferred as a possible later phase.
- C: A plus best-effort closed-format readers. Fragile against upstream app updates; later, as plugins if at all.

## Design

### 1. Tokens and dark chrome

- Replace hard-coded colours in components with role tokens (add roles where a colour has no token yet, e.g. `--danger`, `--on-strata`). Colours that are **content** (ink swatches, paper swatches, folder colours) stay literal.
- Add a dark value for each token under `html[data-theme="dark"]`; document both columns in `docs/DESIGN.md`. Dark values keep AA contrast (4.5:1 body text, 3:1 UI parts) against `--paper` and `--film`.
- **Dark shades** (owner request): Settings > Appearance offers a choice of dark palettes, each a full set of token values: **Dim** (soft slate grey, lowest contrast), **Dark** (default, graphite), **Black** (true black `#000` surfaces, saves power on OLED screens). The flipped "None" page uses the chosen shade's `--paper`. All three must pass AA. A shade is just a token set, so a plugin can register more (registry principle).
- `Theme: Light / Dark / System` (default System). System follows `prefers-color-scheme` live. Set `data-theme` before first paint (from stored pref) to avoid a light flash. Native title bar / Android system bars follow the theme where Tauri allows.

### 2. Paper colours and dark pages

- **Colours** (owner: "the most popular ones"): **None** (`#FFFFFF`, replaces "White"), Off-white, Drafting film, Cream, Legal yellow, Pale blue, Pale green, Pink, Grey, Kraft brown, Dark. Exact hexes: builder's call (soft, low chroma, ruling still readable).
- **Textures**: a second row of swatches: **Crumpled**, **Kraft** (fibrous brown), **Recycled** (speckled), **Parchment**, **Linen**. A texture is a tint plus a pattern; ink draws on top. Patterns are procedural (a fragment-shader noise function seeded per page), so there are no image assets to license or ship and they cost nothing at rest; for the overview picture and thumbnails they render once into the page's cached background.
- Setup gains an optional `texture` field (id string, absent = flat colour). Old apps ignore unknown setup fields (`pick` in `doc/paper.ts:126`), so old versions show the tint only: compatible, no format version bump. Textures live behind a small paper-texture registry so a plugin can add more.
- Exports: PDF and image exports render the texture as a raster background at export resolution; SVG embeds it as an image. "Flatten & redact" treats it like any background.
- "None" is stored as `#FFFFFF`, so old white notes become "None" automatically.
- **Adjust for dark theme** switch (global pref, default on) under the swatches in Page setup (`PageManager.svelte`), mirrored in Settings > Appearance. Effect only while the theme is dark.
- When active, for pages whose paper is exactly `#FFFFFF`:
  - Paper draws as the dark `--paper` token value; ruling uses the existing dark-paper rule colour.
  - Stroke colours flip lightness and keep hue (HSL L → 1 − L, or an equivalent perceptual flip: builder's call, as long as black → near-white and saturated mid colours stay recognisable).
  - Multiply-blend strokes (marker, highlighter) keep their **original colour** and draw with screen blend instead (screen is multiply's dual on a dark ground, so yellow highlighter stays yellow and text under it stays readable). *Builder's call made in design: owner's rule was "highlighters don't flip"; the blend change is what keeps that true visually.*
  - Images, stickies' own colours, PDF page backgrounds and PDF marks do not flip.
  - Pages with any other paper colour, or any texture, draw exactly as stored.
- Implementation point: the renderer gets a per-page "flipped" flag and resolves colours through a second cached map (`rgbFlipped`), so the cost is one lookup per colour, not per vertex. Thumbnails and the overview picture follow the display (they are on-screen). Every export path, the colour picker, recent colours and the lasso Recolour chip use the stored colours.
- Toggling the switch or theme redraws visible pages and invalidates thumbnails; no document change, no undo step.

### 3. Settings

New **Appearance** section first: Theme, Adjust for dark theme. **Storage** gains:
- **On startup**: Resume / Library / New note (moved from the library options menu; remove it there).
- **When a new note's name is taken**: Pick a new name (default, today's behaviour) / Replace the existing note. Replace moves the old file to the Bin (not a hard delete) so it is recoverable.

**Help** (or bottom of Settings): **Show welcome again** re-opens onboarding.

### 4. Onboarding

- Shown once, on first launch (pref `welcomed`), over the library. Also from "Show welcome again".
- One screen, minimal styling:
  - Title and a one-line hello.
  - **Import files** button: system picker for `.xopp`, `.sbn2`, `.rnote`, `.pdf`, `.strata` (multi-select). Imported notes land in the notes folder root and the library shows them.
  - "From another app" row: GoodNotes, Samsung Notes, OneNote, Notability. Each opens a short card: how to export as PDF in that app (3 steps), then a button into the same picker.
  - **Skip**: always visible, top right and keyboard-reachable first; sets `welcomed` and shows the library.
- Never shown to browser guests joining a collab session (phase 9); they go straight into the shared note.
- Getting through it (import or skip) never asks about Pages or Canvas.

### 5. Importers

- New `app/src/lib/import/registry.ts` mirroring the exporter registry: `Importer { id, label, exts, run(bytes, name) → NoteDoc (+ assets) }`. Built-ins registered in `import/builtins.ts`. PDF and `.strata` registered as importers too (wrapping today's paths), so `openPaths` dispatches by extension through the registry.
- **Xournal++ `.xopp`**: gzipped XML. Map each `<page>` to a page (size from width/height, background colour/style to paper colour and nearest template: plain/lined/graph/dotted), each `<layer>` to a layer, `<stroke>` to a stroke (per-point widths become pressure; tool pen/highlighter/eraser-less to Strata pen/highlighter brush), `<text>` to a text box, `<image>` to an image item. PDF backgrounds referenced by path: import the page as blank and tell the user which pages had an external PDF (no silent loss).
- **Saber `.sbn2`**: BSON; pages, strokes with pressure, colours, backgrounds, images. Same mapping rules.
- **Rnote `.rnote`**: gzipped JSON; one infinite canvas or document format. Map strokes (brush/pen styles to nearest Strata brush), shapes to ink, text to text boxes, images to images. Rnote's endless document maps to Pages with "endless scroll"; its infinite format maps to Canvas.
- Unknown elements are skipped and counted; after import a non-modal note says "Imported 3 pages; skipped 2 items Strata can't show yet".
- Importers live in the library's Import menu as well as onboarding.
- Test fixtures: small real files saved from each app (owner may need to supply or the builder can generate from the apps' open-source sample docs); unit tests map fixture → expected pages/strokes counts and a colour/pressure spot check.

### 6. Pages or Canvas

As agreed 2026-12-10:
Revised by owner 2026-12-10 (no prompt):
- **New note button**: a plain tap or click makes the default kind at once (**Pages** unless changed). An arrow beside the button, or press-and-hold on it (touch and pen), opens a small menu: **Pages** / **Canvas**. Applies everywhere a new-note button exists (library, tab bar). Keyboard: the arrow is its own focusable button; the menu also opens with Alt+Down on the main button.
- **Settings > Storage > New notes are**: Pages (default) / Canvas.
- Canvas puts collaboration and layers within easy reach and hides page-editor options; Pages keeps page tools up front with collab/layers one step deeper.
- Page manager gets **Convert to Canvas / Convert to Pages**, one undo step. Pages → Canvas keeps ink at its stacked positions; blocked (with a reason) for notes with PDF or image pages. Canvas → Pages puts all ink on one custom page sized to fit, no stroke cut at edges.

### 7. Accessibility

- Run the accessibility-review skill (WCAG 2.1 AA) on: library, note with rail/picker/wheel/layers, page manager, settings, export sheet, onboarding, collab and sync sheets. Both themes, desktop and emulator `strata36`.
- Fix findings in this phase: contrast, focus order and visible focus, names/labels, 44 px touch targets, reduced motion, screen-reader announcements for async states (save, sync, import results).
- Also run design-critique at the end (spec requires it after phase 10), fixing only issues that are not visual-direction questions (those go to the final redo).

## Done when

- Theme switch works live on desktop and Android with no light flash at launch.
- A "None" page with black/blue ink and a yellow highlighter reads correctly in dark with the switch on, and its PDF export draws the same colours as with the theme light (compare rendered pixels, not bytes: PDFs carry timestamps).
- 10a perf harness (`app/scripts/perf-10k.mjs`) holds within 10% in dark theme with flipped pages.
- `.xopp`, `.sbn2`, `.rnote` fixtures import with editable strokes; skipped-item count shown.
- Onboarding shows once, Skip works from keyboard and touch, "Show welcome again" works.
- Accessibility findings fixed or logged with a reason.
- CHANGELOG entry, tag v0.10.1 (push only after asking).

## Left to the builder

- Exact hex values for dark tokens and new paper colours (must pass contrast checks).
- The lightness-flip formula.
- Parsing libraries (prefer none: gzip via existing deflate code, XML via DOMParser, a small BSON reader).
- Press-and-hold duration for the new-note menu (match the tool wheel hold).
- Task order in the plan (tokens first is suggested, since dark theme, onboarding and a11y all depend on it).
