# Strata design tokens

Subject: a pen-first notebook and sketchbook. Audience: people who write and draw with a stylus on a tablet or 2-in-1. Primary job: get out of the way of the pen.

## Principles

1. **The page is the product.** Chrome floats over the canvas, never frames it. No title bars, no docked panels while drawing.
2. **Chrome recedes while the pen is down.** Floating controls fade to 25% opacity during a stroke and return on pen-up.
3. **Show the mark, not an icon of the mark.** Brush buttons show a live sample stroke drawn with that brush, size and colour. This is the one memorable element; everything else stays quiet.
4. **Reach, not hunt.** Every common action is within two taps. Touch targets are at least 44×44 CSS px.
5. **No modal while drawing.** Feedback is inline (a toast-free state change), never a dialog.

## Colour

| Token | Hex | Role |
|---|---|---|
| `--paper` | `#F6F7F4` | Canvas background, cool off-white with a faint green cast (graphite on drafting film, not cream) |
| `--graphite` | `#22282A` | Default ink and primary chrome text |
| `--slate` | `#5B6568` | Secondary text, inactive icons (5.5:1 on `--paper`, 5:1 on `--film`; was `#667073` until v0.4, under 4.5:1 for small text on `--film`, and `#7B8588` until v0.3) |
| `--film` | `rgb(233 237 235 / 0.86)` | Floating chrome surface (with backdrop blur) |
| `--rule` | `#D3D9D7` | Hairline borders on chrome only |
| `--strata` | `#1F6E78` | Selection, active tool ring, focus ring. A deep mineral teal, the colour of a cut rock face |

Ink swatches (phase 1): graphite `#22282A`, cobalt `#2450A8`, vermilion `#C8412E`, moss `#4F7A2E`, ochre `#C99A2E`, highlighter yellow `#F2D43A`.

### Dark shades (phase 10b)

Tokens live in `app/src/lib/theme/tokens.ts` (the source of truth; `tokens.test.ts` checks AA for every set). Theme is Light / Dark / System; the dark palette is one of three shades. A plugin can `registerShade` more.

| Token | Light | Dim | Dark (default) | Black |
|---|---|---|---|---|
| `--paper` | `#F6F7F4` | `#2A3134` | `#1B2022` | `#000000` |
| `--graphite` | `#22282A` | `#EEF1F0` | `#E6EAE8` | `#E8ECEA` |
| `--slate` | `#5B6568` | `#B6BFC1` | `#A3ADB0` | `#9DA7AA` |
| `--film` | `rgb(233 237 235 / .86)` | `rgb(52 60 64 / .88)` | `rgb(38 45 48 / .88)` | `rgb(18 22 24 / .9)` |
| `--rule` | `#D3D9D7` | `#4A5558` | `#3A4447` | `#2C3436` |
| `--strata` | `#1F6E78` | `#7CC4CE` | `#5FB3BE` | `#56A9B4` |
| `--on-strata` | `#FFFFFF` | `#12191B` | `#0E1416` | `#000000` |
| `--danger` | `#A93A2A` | `#FF9E96` | `#FF8A80` | `#FF7B72` |
| `--surface` | `#FFFFFF` | `#343C40` | `#252B2E` | `#121618` |
| `--desk` | `#E3E7E4` | `#22282B` | `#141819` | `#000000` |
| `--shade-rgb` | `34 40 42` | `0 0 0` | `0 0 0` | `0 0 0` |

`--strata-rgb` is derived from `--strata` for translucent tints (`rgb(var(--strata-rgb) / .08)`). Content colours (ink, paper and folder swatches, brush samples) stay literal in components.

## Type

Atkinson Hyperlegible Next (variable, bundled via `@fontsource-variable`) for all chrome. Chosen for legibility at small sizes on high-DPI tablets and because it was designed for low-vision readers; it fits a tool whose text is all labels, numbers and short menus. One family only.

Scale (1.25 ratio, 15 px base): 12 / 15 / 19 / 23 / 29. Weights 400 and 600. Sentence case everywhere; no all-caps labels.

## Layout

```
+--------------------------------------------------+
| (o)                                     [↶] [↷]  |
| [~]                                              |
| [~]   canvas (full bleed, pan/zoom/rotate)        |
| [~]                                              |
| ---                                              |
| (•)(•)(•)                        [ 0° reset ]    |
| (•)(•)(•)                                        |
| [size]                                           |
+--------------------------------------------------+
```

- Tool rail: vertical, floating, inset 12 px from the left edge, vertically centred. Holds brush samples, eraser, swatches and size. Handedness switch (mirror to the right) comes with settings in phase 10.
- Undo/redo: top right, the most-used pair, reachable by the non-drawing hand's thumb.
- View indicator: bottom right, appears only when rotated or zoomed away from 100%; tap resets.
- Radius: 22 px on the rail (pill), 12 px on buttons. Shadow: one soft shadow, `0 6px 24px rgb(34 40 42 / 0.12)`, rail only.

## Library and page manager (phase 3)

- The library is a full-screen page on `--paper`: a top bar (Notes / Recent / Bin, search, options), then the folder title at 29 px.
- **Note cards are their first page.** A note with more pages shows up to three sheet edges under the card, 4 px apart, like strata in a rock face. This is the library's one memorable element; folders, pins and tags stay quiet.
- Folders are white tiles with a 6 px colour tag on the left. Folder tags use the ink palette plus slate.
- The page manager is a bottom sheet (22 px top radius) over the canvas, with Pages and Page setup views. Selection is a 3 px `--strata` outline; a drop position is a 3 px `--strata` bar.
- Destructive actions use `#A93A2A` text, and confirm with a dialog only when files are affected (move to bin, delete for good).
- The canvas desk (outside pages) is `#E3E7E4`.

## Brushes (phase 4)

- **Brush samples are the brush.** Each slot and list row shows a short stroke drawn with that brush in the current colour (eraser brushes in pale `#B4BCBE`), never an icon. This is the phase's one memorable element.
- The rail holds six quick slots. The active slot has a 2 px inset `--strata` ring; tapping it opens the picker beside the rail. A brush that isn't a quick slot gets a temporary extra slot while active.
- The picker is a non-modal `--film` glass panel: set tabs, then rows with an 84 px sample, the name, and Edit, Duplicate and quick-slot actions. It closes on pen-down, Escape or tapping the active slot again.
- The editor is a right-side panel: name, a scratch pad at the top, then collapsible sections (Tip open by default). Reset appears only for brushes with a built-in base.
- Sliders are precise: dragging off the track slows them down instead of letting go.

## Rail and colour (phase 5)

- The rail docks to any window edge: drag its grip (the dotted end button) and it jumps to the nearest edge; on top and bottom it lies down. Tapping the grip collapses the rail to the active brush and an expand chevron. Panels that open beside the rail follow its edge (`--beside-*` variables on `.ui`, set per `html[data-rail]`).
- A short `--rule` pill on the rail's outer edge (44 px hit area, `--strata` on hover and focus) resizes the rail: the edge follows the pointer, 70–130%, arrow keys step 5%. The default 85% gives about Samsung Notes' 40 px tool buttons. Settings has the same control and Interface size (80–150%), which zooms every control and panel but never the ink.
- Settings open as a sheet over the note (sliders icon beside undo, Ctrl+,), opposite the toolbar, Display first, so changes show on the page. Size sliders preview live, at most one re-layout per frame, and save on release; while the interface size is dragged the sheet counter-zooms to keep its saved size, so the slider stays under the finger.
- Size and opacity are two precise sliders side by side under one dot that previews both. On windows shorter than 860 px the rail tightens (38 px tools, shorter sliders) and scrolls only if it still doesn't fit.
- The last swatch is "More colours": a rainbow ring around the current ink. It opens the picker: an HSL square (saturation across, lightness down) over a hue strip, HSL/RGB/Hex fields, recent colours (the last 12 actually drawn with), the Ink palette and the user's palettes. Palette chips are 36 px circles; the chosen one gets a 2 px `--strata` halo.

## Selection and shapes (phase 5)

- The lasso draws a dashed `--strata` path. The selection is a dashed box that rotates with its contents, with four 44 px corner handles and a rotate handle 32 px above the top edge. A `--film` action bar floats under the box: Recolour (shows the current ink), Change brush, Duplicate, Move to layer (only with more than one layer), Delete, Deselect.
- A snapped shape shows round 44 px handles at its control points (ends, corners, the arc's middle, an ellipse's axes, and a rotate handle on rectangles). Tapping a shape with the lasso brings them back.

## Tool wheel (phase 5)

- **The ring of live brush samples is the phase's one memorable element.** A 248 px `--film` disc: the active brush drawn large in a white 72 px heart (tap to close), eight wedges around it (quick slots 1–6 as samples in the current ink, then eraser and lasso), the active wedge white with a `--strata` edge.
- The outer band carries the rest: size on the left arc and opacity on the right (both fill upward in `--strata`), undo and redo at the top, the five most recent colours and "More colours" along the bottom.
- It opens centred on the trigger, clamped inside the window, scaling in over 120 ms (none under reduced motion). Pinned, it sits at 70% in the corner away from the rail.

## Layers (phase 5)

- The rail's layers button (stacked sheets) shows a `--strata` count badge once a page has more than one layer. Drawing on a locked or hidden layer swaps its glyph for a lock or crossed eye and pulses it for 1.5 s (a steady highlight under reduced motion).
- The panel is a non-modal `--film` panel beside the rail, like the brush picker: rows top layer first, each with eye, lock, name over a precise 0–100% opacity slider, a grip and delete. The active row has the 2 px inset `--strata` ring. Double-tap or F2 renames inline. Deleting a layer with strokes asks inline ("Delete 12 strokes"), never in a dialog. A page always keeps one layer.

## Motion

- Chrome fades on pen-down (120 ms) and pen-up (200 ms).
- One curve, `--ease: cubic-bezier(0.2, 0.7, 0.2, 1)`, and two durations: `--t-fast` 150 ms for feedback (hover, surface steps) and `--t-enter` 220 ms for things that appear.
- Menus, dialogs and the settings sheet fade in and rise 4 px. Buttons settle to 96% while pressed. Library cards settle in once, 30 ms apart (at most 8 steps).
- `prefers-reduced-motion` removes all of it (opacity jumps, no scale).

## Note screen redesign (December 2026)

Character: exact, unhurried, a little mineral. World: drafting film, graphite, cut rock strata.

- **Groups, not tiles.** The top left is one `--film` group (library, tabs, save state, new, open; radius 16, padding 4, controls inside are transparent with radius 12). The top right is one group: share, settings, fingers, a hairline, then undo and redo. Zoom and page count join into one group when both show.
- **The ledge is the signature.** The active thing rests on a short `--strata` line that grows in over `--t-enter`: under the active note tab, the library place and the settings tab; along the rail's outer side for the active tool (it follows the docked edge). It replaces the inset ring. Nothing else uses it.
- **Brush slots are drawn at each brush's own default size**, so fineliner, marker and highlighter read apart; the active slot shows the live size. Same on the tool wheel.
- **Colour and size on the rail.** The current ink leads as a 34 px chip (tap for all colours) above the six presets. Size and opacity are 6 px tracks that fill in `--strata` with an 18 px paper knob, a size glyph and an opacity glyph under them.
- **Saved is quiet.** The save state is `--slate`; only errors take colour.
- Settings are split into tabs: Look, Pen and touch, Notes, Sync. They reopen on the tab last used.

## Accents and polish (December 2026)

- **Accent is a choice, surfaces are not.** Settings → Look offers Teal (default, each shade's tuned value), Cobalt, Moss, Vermilion, Ochre, Plum, Graphite, and System: the wallpaper colour on Android 12+ (`system_accent1_600` light, `_200` dark) or the Windows accent. Any accent is fitted per theme (`withAccent` in theme/tokens.ts): mixed toward black or white until it reads at 4.5:1 on `--paper`, with white or the paper colour on top, whichever reads better. Neutrals never take the accent.
- **Black is AMOLED.** The Black shade is labelled "Black (AMOLED)".
- **Short choices are segmented controls.** In Settings, Theme, Dark shade, controls while drawing, brush images and renderer are one segmented row; the native radios stay inside for keyboard and screen readers. Longer choices stay as radio lists.
- **One main action in the library header.** New note leads; Import and Join live in its menu; New folder and Select are quiet 20 px icons.
- **Folders are quiet tiles.** A colour tag is an 8 px dot before the name; an empty folder says "Empty".
- **Note cards fill the row** (`minmax(168px, 1fr)`), so a tablet isn't mostly empty.

## App icon (December 2026)

Three ink strokes stacked like layers, gold `#E0B45C`, pale teal `#8CC0BC` and cream `#F3EFE4` on deep teal `#12393F`. The sources are the SVGs in `app/logo/`. To regenerate, run `pnpm tauri icon logo/icons.json` in `app/`, delete `src-tauri/icons/ios`, and copy `src-tauri/icons/128x128.png` to `static/favicon.png`.
