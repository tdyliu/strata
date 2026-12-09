# Phase 6a rulings and deferred minors

Decisions made during execution of 2026-12-08-phase-6a-pdf.md, each with its cost if wrong.

## Rulings

- - T14 "Save a redacted copy…" references "Task 15 save-copy", but T14 defines Save a copy as. Ruling: it opens T14's own save-copy chooser preset to Flatten & redact — T14 owns that UI — cost if wrong: none.
- Task 1: Ruling: reads_v2_refuses_v4 test rewritten as reads_v3_as_4_refuses_v5 — v4 is now valid — none
- Task 2: Ruling: Infinite/Endless paper also disabled when any page has a background — layoutPages can't keep a PDF page's size on unbounded paper — a PDF can't become an infinite canvas
- Task 3: Ruling: four-turn test asserts within 1e-3, not bit for bit — float32 H-(H-y) isn't exact; stored precision is 0.01 units (DECISIONS) — repeated rotations drift sub-0.001 units
- Task 4: Ruling: no "calls no page render" spy test — pdf.js proxies aren't exported to spy on; pdfToNote only calls getPage/view/rotate (read the code) — cost: a later render call there would go unnoticed by tests
- Task 4: Ruling: PDF tabs skip save/autosave until Task 14 — writing the .strata zip over a .pdf would destroy it — intermediate commits can't save PDF edits
- Task 4: Ruling: encrypted fixture hand-built (RC4 R2) since no PDF tools are installed and pdf-lib can't encrypt
- Task 4: Ruling: browser-preview check moved to Task 5 — white pages alone prove little
- Task 5: Ruling: off-screen pages request nothing (plan: 256 px) — thumbnails render on demand via bgBitmapReady instead — cost: a page scrolled into view shows paper for a moment
- Task 5: Ruling: BgCache gains frame()/has()/clear() and a shared onBgReady listener set — several engines (ScratchPad) share one cache — none
- Task 6: Ruling: templateFor logic lives in pure folders.ts (folderTemplate), tested there; LibraryStore.templateFor delegates — .svelte.ts store is awkward to unit test — none
- Task 6: Ruling: "NoteDoc.create takes a template" passed on first run (create(setup) landed in Task 4) — noted, not a fake red
- Task 6: Ruling: page setup's template cards now set only the default for new pages (was: restyle every page); per-page changes move to Task 7's page style menu — owner asked for Samsung-Notes-style per-page templates — cost: one less "all pages" shortcut until page style's select-all
- Task 7: Ruling: page style is a third view in the page manager (Pages / Page style / Page setup), not a separate sheet or a per-page overflow in the stack — keeps it ≤2 taps (page chip → Page style) without new chrome over the canvas — cost: no direct per-page entry from the stack
- Task 7: Ruling: StyleChoice/StyleCtx shapes differ from the plan's (preview descriptor + apply(ctx) with UI-supplied pickFile/pickPdfPages; pure applyTemplate/applyCopyOf/applyPdfPages/applyImage exported for tests) — keeps the logic testable without DOM — none
- Task 7: Ruling: read DESIGN.md tokens instead of loading the frontend-design skill for each UI task — the design system already exists; the skill is for new directions — cost: less design exploration
- Task 8: Ruling: 'insertPages keeps bg, size and rotate' passed on first run (Y.Map clone already copies them) — kept as a characterization test
- Task 9: Ruling: marks API is free functions in marks.ts (marks/addMark/deleteMark/readMarks(doc,…)) not NoteDoc methods — keeps note.ts from growing; same semantics (one undo step each) — none
- Task 9: Ruling: selectionQuads(rects, toLocal) instead of (range, pageEl, pageSize) — pure, testable with fake rects, handles a rotated view by mapping all four corners — none; its tests live in marks.test.ts, not pdf/text.test.ts
- Task 9: Ruling: ToolWheel unchanged (its ring is a fixed 8 wedges); Select text is a rail button shown only when a page shows a PDF, plus the T shortcut — cost: no wheel entry
- Task 9: Ruling: over the page in text mode, mouse drag selects (doesn't pan); wheel is forwarded to the canvas; touch pinch over the page isn't — cost: on touch, pinch outside the page or leave text mode
- Task 10: Ruling: form values are per page (page.fields), not a note-wide `fields` map as FORMAT.md first said — clean copies of one worksheet page would otherwise share answers; moved pages carry their values; FORMAT.md updated — cost: Task 13 must give same-named fields on copied pages distinct names when writing AcroForm values
- Task 10: Ruling: pageFields(page, rotate) per page instead of readFields(pdf, map) — the overlay loads only visible pages, cached per asset:index:rotate — none; fieldValue/setField are free functions in forms.ts (doc, page, name)
- Task 10: Ruling: rect test tolerance 1.5 world units — pdf-lib pads widget rects by half the 1 pt border — none
- Task 10: Ruling: pen over a field: pointerdown re-dispatched to the canvas (capture then follows the canvas) — not verified with a real pen; mouse/touch/keyboard fill verified in browser (text, checkbox, radio, select; undo of select)
- Task 11: Ruling: redaction marker is a tool of its own (Tool "redact", REDACTION_MARKER constant), not a brush in the default set — adding it to the set broke the spec'd 15-brush set and existing seeded libraries would never get it; a tool also can't be edited into a see-through brush — cost: no quick-slot for it
- Task 11: Ruling: `redact` joins brushHash only when true — every existing brush keeps its key, no duplicate snapshots — none
- Task 11: Ruling: round hard tip, not square (no procedural square tip exists); strokes forced #000000, opacity 1, size ≥ 3� the marker's min — cost: rounded ends
- Task 11: Ruling: Signature and Redaction marker are rail buttons shown (with Select text) when a page shows a PDF, not ToolWheel/overflow entries — the wheel is a fixed 8 wedges; there is no toolbar overflow — cost: not reachable on plain notes
- Task 11: Ruling: placeSignature lives in SignaturePad (needs the engine); store functions take a Storage arg for tests; brushTool(t) helper replaces `tool !== "lasso"` checks in rail and wheel
- Task 12: Ruling: renderPage with background:false draws twice (white and black paper) and derives alpha from the difference — the GL canvas is opaque (alpha:false); textured-stroke Stamps in Task 13 need transparency — cost: two GL passes per ink-only picture
- Task 12: Ruling: background pictures draw form values themselves (text, tick, radio dot) onto the pdf.js render — on screen fields are HTML inputs, so the bg render (ENABLE_FORMS) has none — cost: simpler look than the PDF's own appearance streams
- Task 12: Ruling: 'outline null for pencil' uses a stamped-grain pencil like the default set's — LEGACY.pencil is a ribbon brush — none
- Task 12: Ruling: bg.ts `load` exported as renderBg (cache and export share it)
- Task 13: Ruling: buildPdf = preparePdf (main thread: pdf.js, GL pictures, idle between pages) + assemblePdf (pure pdf-lib, run in pdf.worker.ts; called directly when there is no Worker/DOM, as in tests); buildPdf takes an optional deps.picture so Node tests use plain PNGs — none
- Task 13: Ruling: rotation test checks geometry (Ink InkList point through pdf.js's viewport lands at page-local (10,10)) instead of comparing GL pixels — Node has no WebGL — cost: no pixel-level check of rotated universal content (verified visually for rotate 0 only)
- Task 13: Ruling: later copies of the same source page drop their widgets and get their values drawn as text/marks; the first copy keeps live fields — keeps per-page values (Task 10) without renaming AcroForm fields — cost: copies aren't fillable in other apps
- Task 13: Ruling: encrypted source PDFs (pdf-lib can't copy them) go in as a 300 dpi picture of the page with its form values; ink stays vector on top — cost: their text isn't selectable in Strata/Universal output
- Task 13: Ruling: highlight colour = 35% mix over white, multiplied (matches the screen); ruling colour pre-mixed 60% over paper instead of transparency
- Task 13: Ruling: test 'redact: no fonts' checks the /Font dictionary is empty (pdf-lib always writes an empty one)
- Task 14: Ruling: on reopen, pages that showed an image are rebased to their saved PDF page too (image baked in, size pinned to the shown size, rotate cleared) — the image asset isn't attached, so keeping kind:image would lose it; plain pages keep their template — cost: the image can't be swapped back out after a round trip
- Task 14: Ruling: a Strata-mode "Save a copy as" retargets the tab (like notes' Save as); Universal and redacted copies leave the tab on its file and are refused over the open path — none
- Task 14: Ruling: redaction question uses AskDialog with a new `alt` answer; Cancel pauses autosave for that tab ("hold") until an explicit save asks again — spec says autosave waits and doesn't nag — none
- Task 14: Ruling: tab.notice / tab.error shown in the save-status menu (import notice, password notice); status reads "Saved as a Strata PDF" for PDF tabs
- Task 14: Ruling: native check (tauri dev: draw, autosave, reopen, view in another viewer) moved to Task 17's native smoke — the browser build has no file writes; covered here by the reopen/strip unit tests and dialog checks in the preview
- Task 15: Ruling: Exporter gains `fields` (select/toggle the sheet draws) beside the plan's `options` Component — built-ins need no components; plugins can still bring one — none
- Task 15: Ruling: ExportFile gains `{name, note: true}` so the .strata exporter is written by the tab (thumbnails, assets) via writeCopy — none
- Task 15: Ruling: Export entry lives in the save-status menu and the page manager (with its selection) plus Ctrl+E; no separate overflow menu exists — none
- Task 15: Ruling: browser build exports as downloads (Strata note hidden there); desktop uses the save dialog — none
- Task 15: Ruling: native export to all PDF modes deferred to Task 17 native smoke; preview checked SVG and PNG downloads (valid PNG header, svg sized 794�1123) — synthetic pointer events didn't draw, so stroke output there is covered by svg.test only
- Task 16: Ruling: LayerPicture carries pixels and PNG bytes (`image`, `png`) instead of a canvas, so PSD/ORA assembly is pure and testable in Node; layer opacity kept as a property via new RenderOpts.layerOpacity:false — none
- Task 16: Ruling: every Strata layer is exported, hidden ones as hidden layers (not dropped) — painting apps can show them — none
- Task 16: Ruling: in the browser build ORA reports "needs the desktop app" (zip writing is native); PSD downloads — none
- Task 17: Ruling: stripped stray U+0018 bytes (present since v0.5.0) before Unicode symbols in app/src and app/tests — they were in UI strings (page manager rotate buttons) and broke the smoke test's button name; cause is bash heredocs in this environment, so text with … → ⟲ etc. goes through Write/Edit from now on — none
- Task 17: Ruling: design/a11y review of new sheets done from screenshots taken during Tasks 7–16 and this task; fixed export rows to 44px touch targets; all new dialogs use aria-labelledby, Escape cancels, :focus-visible rings — a full native critique of every sheet not repeated — cost: minor visual nits may remain

## Deferred minors

- Task 12: shapes.test 4 ms timing failed again (4.15 ms) under full-suite load; re-ran — Final: minor (deferred): shapes recognize perf test is flaky near its 4 ms limit in the full suite
- Final: minor (deferred): the one-time redaction question can open from autosave 2 s after the last edit, possibly as the user starts the next stroke
- Final: minor (deferred): ORA export isn't available in the browser build (zip writing is native)
- Final: minor (deferred): shapes.test "2,000 points in under 4 ms" timing test is flaky under load
- Final: minor (deferred): Android PDF open-with/save untested on a device (emulator only builds)
