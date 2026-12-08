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
| `--slate` | `#7B8588` | Secondary text, inactive icons |
| `--film` | `rgb(233 237 235 / 0.86)` | Floating chrome surface (with backdrop blur) |
| `--rule` | `#D3D9D7` | Hairline borders on chrome only |
| `--strata` | `#1F6E78` | Selection, active tool ring, focus ring. A deep mineral teal, the colour of a cut rock face |

Ink swatches (phase 1): graphite `#22282A`, cobalt `#2450A8`, vermilion `#C8412E`, moss `#4F7A2E`, ochre `#C99A2E`, highlighter yellow `#F2D43A`.

Dark theme arrives in phase 10; tokens are named by role so it is a palette swap.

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

## Motion

Only in response to the pen: chrome fade on pen-down (120 ms) and pen-up (200 ms). `prefers-reduced-motion` removes the fade (opacity jumps).
