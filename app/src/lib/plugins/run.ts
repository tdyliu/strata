/** Running a plugin's command on the open note. */
import type { InkEngine } from "../ink/engine";
import type { Options } from "./manifest";
import { applyEdits, pagesFor, readPictures, type Given } from "./note";
import { runPlugin } from "./sandbox";
import { named, type ActiveCommand } from "./store.svelte";

/** Resolves once the pen is up: a plugin's edits, like another device's, never land mid-stroke. */
async function penUp(engine: InkEngine) {
  while (engine.state.drawing) await new Promise((ok) => setTimeout(ok, 50));
}

/**
 * Gives the command its pages, applies what it answers as one undo step, and returns what it says.
 * `files`: the open note's pictures. `stroke`: one just drawn, for a command used as a tool; it's given
 * nothing else of the page.
 */
export async function runCommand(
  engine: InkEngine,
  { plugin, command }: ActiveCommand,
  files: Map<string, Uint8Array>,
  options: Options = command.defaults,
  stroke?: { page: number; id: string },
): Promise<string> {
  const { manifest: m, code } = plugin;
  const doc = engine.doc;
  const pictures = m.permissions.includes("pictures") && !stroke;
  const where = { ...engine.placement(), ...(stroke ? { page: stroke.page } : {}) };
  const read = m.permissions.includes("read");
  const pages = command.scope === "note" && !stroke ? [...Array(doc.pages.length).keys()] : [where.page];
  const ids = doc.pageIds;
  const given: Given = { pages: new Map(pages.map((i) => [i, ids[i]])), page: where.page, layer: where.layer, pictures };
  const sel = engine.state.selection;
  const input = {
    page: where.page,
    pages: pagesFor(doc, pages, read, pictures ? (name) => files.get(`assets/${name}`) : undefined, stroke?.id),
    selection: stroke ? [stroke.id] : read && sel ? [...sel.ids, ...(sel.items ?? [])] : [],
    /** Middle of what's on screen, on the current page. */
    center: where.at ?? [where.area[0] / 2, where.area[1] / 2],
    color: engine.color,
    options: Object.fromEntries(command.fields.map((f) => [f.key, options[f.key]])),
  };
  const answer = await named(m, runPlugin(code, { kind: "command", id: command.id, input }));
  given.added = await named(m, readPictures(answer));
  await penUp(engine);
  if (engine.doc !== doc) throw new Error("You switched notes before it finished, so nothing was changed.");
  if (engine.state.selection) engine.select(null); // its strokes may be about to change under it
  const mayEdit = m.permissions.includes("edit");
  try {
    if (mayEdit) for (const p of given.added) files.set(`assets/${p.asset}.${p.ext}`, p.bytes);
    return applyEdits(doc, given, answer, mayEdit);
  } catch (e) {
    throw new Error(`${m.name}: ${e instanceof Error ? e.message : e}`);
  }
}
