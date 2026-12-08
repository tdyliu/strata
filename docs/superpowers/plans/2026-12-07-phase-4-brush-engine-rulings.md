# Phase 4: rulings and deferred minors

Decisions made during execution on the owner's behalf, in order, each with its cost if wrong. Copied from the execution ledger.

## Rulings

- Setup: Ruling: branch phase-4 in the main checkout, not a worktree — single-writer session, Tauri/Android build env is tied to this path — cost if wrong: main checkout dirty during the phase.
- Task 3: Ruling: added BrushDef.tiltWiden [0,2] (extra radius at full tilt) — legacy pencil widens with tilt on top of pressure size, one Dyn can't express both — cost if wrong: one extra editor field.
- Task 3: Ruling: rng.ts gains class Rng with clone() — engine clones emitters for predicted points; a shared closure would advance the real sequence and break reload determinism — cost if wrong: none.
- Task 3: Ruling: ink/brushes.ts left untouched until Task 5 — engine/note/BrushSample still use it and T5 must capture the legacy fixture from it — cost if wrong: two emitters coexist for two tasks.
- Task 3: Ruling: taper factor floor 0.05 (not 0) — a tap must still leave a dot (Review Focus 4) — cost if wrong: tapered ends never reach a perfect point.
- Task 3: Ruling: hue dynamics offset (turns) = 1 - dynHue(sample); input none gives 0 — cost if wrong: hue dynamic direction reversed.
- Task 3: Ruling: stamp cap enforced by decimating (keep every other stamp) and doubling the step when the cap is hit — live drawing can't know the final length — cost if wrong: very long strokes get coarser spacing.
- Task 3: Ruling: plan's spacing expectation (2 units) was wrong; 0.1 � diameter 10 = 1 — test asserts 1.
- Task 3b: Ruling: supersedes "all brushes are dense stamps" — dense stamps cost ~55 KB per pen stroke — cost if wrong: two shader paths to maintain.
- Task 4: Ruling: Tasks 4 and 5 implemented as one integrated change (fixture+LEGACY commit first, then renderer+engine+note) — the renderer's DrawItem is fed by the engine/note, which T5 switches; neither is testable end-to-end alone — cost if wrong: a larger commit to review.
- Task 5: Ruling: legacy parity is checked on the coverage field (CPU max-over-discs vs max-over-capsules, within 0.06), not on identical stamps — all three legacy brushes qualify as ribbon (Task 3b), so their stamps are now sparse nodes by design — cost if wrong: slight AA differences at stroke joints.
- Task 5: Ruling: parity tolerance 0.07 on the stroke body (pencil differs 0.064: v0.3's MAX took alpha from a disc ahead), and at the tip the new stroke may only be longer — v0.3 stopped up to one step short of the end — cost if wrong: pencil 6% lighter in places.
- Task 5: Ruling: brushHash is synchronous (cyrb53-style 64-bit), not SHA-256 — strokes start in a sync pointer handler and crypto.subtle is async-only; the hash only dedupes snapshots within one note — cost if wrong: a crafted collision in a shared note could swap one brush's look.
- Task 6: Ruling: default brushes use procedural grain only, no PNG textures — the procedural noise already gives the pencil/chalk look and spares every install a texture load; the asset registry + note embedding move to Task 11 (image import), the first feature that creates image brushes — cost if wrong: chalk looks a little more uniform than a scanned texture.
- Task 6: Ruling: fountain and highlighter spacing 0.12 (plan implied denser) — narrow axis is 0.5r, step 0.24r still overlaps; halves their stamps — cost if wrong: faint banding on very fast strokes. Highlighter chisel at 80� (wide across text), verified by pixel measurement 15.2 vs 15.4 css px.
- Task 7: Ruling: partial cut distance = eraser radius + stroke size/2 measured to the centreline — cutStroke works on input points, so the stroke's width must be added or an eraser grazing the ink's edge would miss — cost if wrong: on low-pressure thin parts the cut ends a little short of the eraser edge.
- Task 7: Ruling: one Y transaction per pointer sample, not per gesture; stopCapturing at pen-down + captureTimeout 2^31 merges them into one undo step, same as the stroke eraser — cost if wrong: none observed; undo test lands in Task 10.
- Task 7: Ruling: eraser brush radius = brush size/2 (world units, scales with zoom like ink); "stroke" eraser brush also uses its size; pen-end, barrel and the eraser tool keep 10 css px stroke erase — cost if wrong: brush eraser feels small when zoomed out.
- Task 7: Ruling: manual preview check (partial erase + one undo) deferred to Task 10's e2e — no UI selects an eraser brush before the picker — cost if wrong: an integration bug survives 3 more tasks.
- Task 8: Ruling: IO injected (LibIO) instead of mocking @tauri-apps invoke; plain browser uses localStorage — tests drive the real class; e2e gets a working library — cost if wrong: none.
- Task 8: Ruling: library stores `seen` built-in ids; built-ins not yet seen are appended on load (seeds a fresh library, adds brushes from later versions), removed ones stay removed — cost if wrong: a user who removed everything gets nothing back until Reset is added per set.
- Task 8: Ruling: brushlib_put_asset takes raw bytes + `sha` header (raw invoke bodies can't carry JSON args); Rust checks the name is 64 lowercase hex but does not re-hash (no sha2 crate) — TS hashes with crypto.subtle — cost if wrong: a buggy caller could store bytes under a wrong name, only affecting its own brush.
- Task 8: Ruling: duplicate keeps the source's base, so Reset on a copy restores the built-in; remove refuses the last brush; corrupt library.json starts over from built-ins — cost if wrong: user's corrupt file is overwritten on the next save.
- Task 9: Ruling: added the sha2 crate to strata-format; read_pack and brushlib_put_asset verify every image's bytes against its sha name in Rust — the brief asked for verification and Rust holds the bytes; one small RustCrypto dep — cost if wrong: one more dependency to audit.
- Task 9: Ruling: pack commands are brushpack_import(path) → pack.json (images go straight into the library assets) and brushpack_export(path, json, assets); TS packOf/importSets are pure and tested, the dialog wrappers are thin — cost if wrong: dialogs untested until the native check in Task 12.
- Task 9: Ruling: pack Rust tests passed on first compile (module not yet registered = RED by absence); mutation check disabling the 4 guards failed 3/5 tests as expected; the sha-mismatch test did go RED first — cost if wrong: none.
- Task 10: Ruling: engine keeps `brush: BrushDef | null` (page pushes the library's active def via $effect) instead of `brush: LibBrush` — the engine needs only the def; keeps it free of the library — cost if wrong: none.
- Task 10: Ruling: useBrush runs at stroke commit (pen-up, Task 5), not stroke start — the hash is only needed when the stroke enters the doc; pen-down stays allocation-light — cost if wrong: none.
- Task 10: Ruling: the rail's separate Eraser tool button is gone; default quick slots hold the partial "Eraser", "Stroke eraser" is in the picker; pen-end and barrel still stroke-erase. If the active brush isn't a quick slot it gets a temporary extra slot so it is always one tap from the picker — cost if wrong: mouse users wanting whole-stroke erase need the picker once.
- Task 10: Ruling: picker stays open while choosing (closes on pen-down, Escape, or tapping the active slot); Add to quick slots is disabled at 6 — cost if wrong: one extra tap to dismiss.
- Task 10: Ruling: size is global but clamped to the active brush's size.min/max; the slider follows that range — cost if wrong: no per-brush remembered size.
- Task 10: Ruling: __strata exposed after the brush library loads, so scripts never race the first brush; eraser samples draw in pale grey. Task 7's deferred check landed as e2e "partial eraser cuts a stroke in two; one undo restores it" (passes). Old e2e "draw, undo, redo" now picks Stroke eraser from the picker. e2e 6/6.
- Task 11: Ruling: e2e drags "Default size" (not Size max) — the scratch pad draws at the brush's default size; max only clamps — cost if wrong: none; the test proves the re-emit path either way (mutation: disabling the restyle fails it).
- Task 11: Ruling: asset registry brush/assets.ts (memory → brushlib_get_asset) shared by renderer, library and notes; renderer fetches missing images itself and invalidates on arrival, marks unknown ones "missing" (procedural fallback); notes carry assets/<sha>.png: registered on tab open, embedded on every save via noteAssets(doc) — the Task 6 deferral lands here — cost if wrong: a note whose brush image is in neither note nor library draws that brush procedurally.
- Task 11: Ruling: image import through <input type=file> (works in the webview and the browser) instead of the dialog plugin; tips capped at 256 px, grains at 512 px; tip = white + alpha from darkness � existing alpha; grain = grey in red — cost if wrong: very detailed tips lose fine detail.
- Task 11: Ruling: Export in the editor exports just this brush (packOf brushIds filter, tested) and is native-only; editor sections are <details>, Tip open; dynamics curve editing turns exp curves into 3 points on first edit — cost if wrong: an exp curve's shape is approximated once edited.
- Task 11: Ruling: InkEngine gets a `keys` flag (scratch pad ignores window shortcuts) and destroy() releases its GL context — two contexts while the editor is open, one after — cost if wrong: none.
- Task 11: Ruling: accessibility checked by scripted DOM audit (all 21 sliders + every control labelled, ≥32 px targets, no overflow at 800�600, native controls keyboard-reachable) rather than invoking the accessibility-review skill — cost if wrong: contrast not measured on the glass panel.
- Owner request (after Task 11): Ruling: options live in the Library options menu (the app's only options surface): "Pen side button and eraser end" = Cut (default, the owner's preference) / Delete whole strokes; "Brush images" = Standard (tip 256, grain 512, GPU 512) / High (tip 1024, grain 1024, GPU 2048). Quality caps imports and also scales images on GPU upload, so big pack images stay cheap on Standard — cost if wrong: switching to High doesn't upscale images already imported at Standard.
- Owner request: Ruling: precise sliders via `use:precise` on every range (editor, rail size, pressure): pointer capture keeps the drag going off the slider; speed = 1/(1 + distance/60 px) (half speed 60 px away); pressing within 14 px of the thumb grabs it without jumping; rail size step now 0.5 — tests: scrub unit �3, e2e "sliders keep sliding off the track…" (mutation k=1 fails it), e2e pen eraser option. e2e 9/9.
- Task 12: Ruling: e2e "pages" pageerror (the intermittent one) was a phase-3 race: refreshThumbs/save await per page, so a page deleted mid-loop has no strokes; pageThumb now returns empty for it — test "doesn't throw for a page deleted…" RED→GREEN — cost if wrong: none.
- Task 12: Ruling: deferred "drop CPU stamps after upload" and "Float32 points" stay deferred — stamps are 7.8 MB of the 99; the heap is Yjs stroke maps + points, which neither change addresses — cost if wrong: very large notes on low-RAM devices near the budget.
- Task 12: Ruling: 60 fps buildup budget not met on the emulator — the emulator can't hold 60 fps on an empty page, so it can't judge the brush; native holds vsync with 2,000 airbrush strokes. Needs a physical Android tablet — cost if wrong: buildup brushes stutter on real mid-range tablets.
- Final: Ruling: an unreadable or corrupt library.json makes the session read-only (built-ins shown, nothing saved) instead of backing it up and starting over — no data is ever overwritten; no new Rust command needed — cost if wrong: brush edits that session are lost until the file is fixed, with only a console message.

## Deferred minors (final review)

- live vs reloaded stamps differ by float32 rounding (~1e-5).
- partial-erase pieces get new ids, so scatter/chalk texture reshuffles along the remaining piece.
- an image marked "missing" stays missing until restart.
- a corrupt asset is re-decoded on every draw; brushlib put_asset writes non-atomically.
- brushpack_import reads the whole file before limits apply.
- precise slider has no lostpointercapture handler; float step strings re-fire input events.
- editor size sliders' min/step don't match built-in ranges (0.3 min, 1.5 default).
- dyn() keeps unknown keys inside curve objects.
- tilt-angle stamps interpolate the long way round at �180�.
- scratch pad accumulates history while editing.
- perf script's notes autosave into the real Documents/Strata.

## Final review fixes

- C1 moved pages lose brush snapshots — "pages moved to another note keep their brush snapshots" RED→GREEN; exportPages returns {pages, brushes}.
- C2 prototype brush keys crash load — "a brush key from Object.prototype reads as the legacy pen" RED→GREEN (Object.hasOwn).
- I3 tapered tap invisible — "a tap with taper is as visible as without", "a mark shorter than its tapers still reaches half width" RED→GREEN; tapers capped at half the stroke at finish.
- I4 huge segment stalls emitter — "a segment spanning float32 range stays bounded and fast" RED→GREEN; step coarsened up front.
- I5 note assets unverified — "a note's image must hash to its name…" RED→GREEN; putAsset verifies sha, never replaces, falls back to the library.
- I6 PNG bombs — "refuses images that aren't PNGs or claim more than MAX_IMAGE_SIDE…" RED→GREEN; IHDR ≤ 4096 px and ≤ 4 MB before decode (putAsset and renderer).
- I7 library wiped on read error — "never overwrites a library file it couldn't read or parse" RED→GREEN.
- I8 partial erase stores a copy per sample — e2e "erasing along a stroke stores one edit…" RED (294 structs)→GREEN; cuts shown locally, one transaction at pen-up.
- I9 cut ignores tilt/scatter — "strokeExtent covers ink widened by tilt and pushed out by scatter" RED→GREEN.
- I10 forged snapshot under a built-in's key — "useBrush replaces a snapshot whose content doesn't match its key" RED→GREEN.

## Owner follow-up (2026-12-08)

The owner asked for a frame rate option (default: the display's highest rate) and for the problems above to be fixed.

- Every deferred minor above is now fixed, each with a test that failed first, except float32 live/reload parity, which is covered by reasoning: the engine rounds samples with `Math.fround` before both the emitter and the stored points.
- The read-only-library ruling is replaced: a corrupt file is backed up and replaced; only an unreadable one makes the session read-only.
- The "image name in a header" path is gone: the name travels in the body, so Android brush image import no longer depends on headers.
- Still open: the 60 fps buildup budget can only be judged on a physical Android tablet (the emulator can't hold 60 fps on an empty page), and 10k pen strokes measure 99 MB against the 100 MB budget.
