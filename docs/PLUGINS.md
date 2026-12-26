# Plugins

A plugin adds page templates, colour palettes, commands, import formats or export formats to Strata. Add one
in Settings > Plugins, from a `.strata-plugin` file or from the bundled examples. The examples' source is in
[`app/plugins/`](../app/plugins/): copying one is the quickest start.

## Make one

A `.strata-plugin` file is a zip of two files:

- `plugin.json`: what the plugin adds.
- `main.js`: its code. Leave it out if the plugin only adds templates and palettes.

```json
{
  "apiVersion": 1,
  "id": "stamp",
  "name": "Stamp",
  "version": "1.0.0",
  "author": "You",
  "description": "Writes DONE in the middle of the screen.",
  "permissions": ["edit"],
  "commands": [{ "id": "done", "label": "Stamp DONE", "keys": ["Ctrl+Alt+D"] }]
}
```

```js
strata.command("done", ({ center: [x, y] }) => ({
  texts: [{ x: x - 40, y: y - 20, text: "DONE", size: 32, color: "#C8412E" }],
}));
```

Zip them and rename the file:

```powershell
Compress-Archive plugin.json, main.js stamp.zip; Rename-Item stamp.zip stamp.strata-plugin
```

Adding a plugin whose `id` is already installed replaces the old version.

## plugin.json

| Field | |
|---|---|
| `apiVersion` | `2`, or `1` for a plugin that should also run in Strata 0.13. Panels, tools and pictures need `2`. Strata refuses a plugin made for a newer API than it has. |
| `id` | Lower-case letters, digits and dashes, up to 40. Every other `id` below follows the same rule. |
| `name`, `version` | Required. `author` and `description` are optional. |
| `permissions` | `"read"`: commands are given ink and text. `"pictures"`: commands are given pictures. `"edit"`: commands may change the note. Commands need at least one; exporters need `"read"`. |
| `templates` | `{ id, label }` plus any of `rule: { every, top }`, `grid`, `dots`, `margin`, `footer`, `staff: { gap, every, top }`. |
| `palettes` | `{ id, name, colors: ["#2450A8", …] }`, up to 32 colours. |
| `commands` | `{ id, label, keys?, scope?, fields?, defaults?, tool? }`. `scope` is `"page"` (default, the page on screen) or `"note"` (every page). |
| `exporters` | `{ id, label, ext, perPage?, fields?, defaults? }`. |
| `importers` | `{ id, label, exts: ["txt"] }`. `strata` and `pdf` can't be taken over, and a built-in importer wins over a plugin's. |

`fields` are options: `{ key, label, kind: "toggle" }`, `{ key, label, kind: "range", min, max, step? }` or
`{ key, label, kind: "select", choices: [["value", "Label"]] }`. `defaults` holds their first values by key. An
exporter's appear in the Export sheet.

**Panels.** A command with `fields` opens a panel beside the page, with those options and a Run button. It stays
open, so the command can be run again. Strata draws the panel; a plugin can't put its own interface on screen.

**Tools.** With `"tool": true` (needs `"read"` and `"edit"`), the panel also has a switch that runs the command on
each stroke as it's drawn. The command then gets a page holding only that stroke, with its id in `selection`. See
[Arrows](../app/plugins/arrows/).

Lengths are in page units: 96 to the inch, so A4 is 794 × 1123. (0, 0) is a page's top-left corner. An infinite
canvas has no edges, and its `width` and `height` are `null`.

## main.js

Plain JavaScript, no imports. It registers one function for each command, exporter and importer in
`plugin.json`. Each may be async, and gets one object:

| | Given | Returns |
|---|---|---|
| `strata.command(id, fn)` | `{ page, pages, selection, center, color, options }` | edits, or nothing |
| `strata.exporter(id, fn)` | `{ title, pages, options }` | a string or a `Uint8Array` |
| `strata.importer(id, fn)` | `{ name, bytes }` | `{ pages, message? }` |

`page` is the index of the page on screen, `selection` the ids of selected strokes, text and pictures, `center` the
middle of the screen on that page, `color` the current ink, and `options` the values of its `fields`. With `perPage`, an exporter runs once for each page.

A page is `{ index, width, height, strokes, texts, images }`:

```js
{ id, points: [[x, y, pressure], …], color: "#22282A", size: 2, tool: "pen" }  // or "pencil", "highlighter"
{ id, x, y, w, h, text, size, color, font: "sans" }                             // or "serif", "mono"; x, y is the top left
{ id, x, y, w, h, rot, crop, type: "image/png", bytes }                         // or "image/jpeg"
```

`images` is empty without the `"pictures"` permission. `rot` is in degrees clockwise about the middle, `crop` (if any)
the part shown, as `[x, y, w, h]` fractions, and `bytes` a `Uint8Array`. Hidden layers, erasers and the pages of an
imported PDF are left out.

**Edits** are any of these, applied together as one undo step:

```js
{
  strokes: [{ points, color, size, tool, like, page }],  // added; page defaults to the one on screen; like: a stroke's id, to use its brush
  texts: [{ x, y, w, text, size, color, font, page }],
  images: [{ x, y, w, h, bytes, page }],            // PNG or JPEG
  update: [{ id, points, color, size, text }],      // only the fields to change; x, y, w, h for a picture
  remove: [id],
  message: "Smoothed 12 strokes.",                  // shown for a few seconds
}
```

If any part is invalid nothing is changed, and the user sees why. Ink on locked or hidden layers is never
touched. Something deleted while the plugin ran is skipped.

**An importer's pages** are `{ width?, height?, template?, strokes?, texts?, images? }`, with images as
`{ x, y, w, h, bytes }` (PNG or JPEG).

Throwing an error shows its message to the user.

## What a plugin can't do

A plugin's code runs only when you use one of its commands, exporters or importers. Each time it gets a fresh
worker inside a sandboxed frame, thrown away afterwards, so:

- It has no network, so it can't send your notes anywhere.
- It can't see Strata's page, your files, other notes, storage, or the native commands.
- It can't freeze the app. After 60 seconds it is stopped.
- It remembers nothing between runs.

Strata checks everything a plugin returns: at most 20,000 strokes, 1,000,000 points and 5,000 text boxes at a time, with 20,000 characters in a
text box and 300 in a word, and 500 pictures or 200 MB of them.
A plugin can still use a lot of memory while it runs, and one with `"edit"` can make changes you don't want, which undo takes back.

Plugins stay on the device you added them to. A page that uses a plugin's template shows blank on a device without
it, and the ruling comes back once the plugin is there. Commands aren't offered in notes you joined as a guest.

## Not in this version

Interfaces a plugin draws itself, new kinds of page objects, sync providers, brushes (use brush packs), and a
plugin directory.
