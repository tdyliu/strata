/** Running a plugin's command on the open note. */
import type { InkEngine } from "../ink/engine";
import { applyEdits, pagesFor, type Given } from "./note";
import { runPlugin } from "./sandbox";
import { named, type ActiveCommand } from "./store.svelte";

/** Resolves once the pen is up: a plugin's edits, like another device's, never land mid-stroke. */
async function penUp(engine: InkEngine) {
  while (engine.state.drawing) await new Promise((ok) => setTimeout(ok, 50));
}

/** Gives the command its pages, applies what it answers as one undo step, and returns what it says. */
export async function runCommand(engine: InkEngine, { plugin, command }: ActiveCommand): Promise<string> {
  const { manifest: m, code } = plugin;
  const doc = engine.doc;
  const where = engine.placement();
  const read = m.permissions.includes("read");
  const pages = command.scope === "note" ? [...Array(doc.pages.length).keys()] : [where.page];
  const ids = doc.pageIds;
  const given: Given = { pages: new Map(pages.map((i) => [i, ids[i]])), page: where.page, layer: where.layer };
  const sel = engine.state.selection;
  const input = {
    page: where.page,
    pages: pagesFor(doc, pages, read),
    selection: read && sel ? [...sel.ids, ...(sel.items ?? [])] : [],
    /** Middle of what's on screen, on the current page. */
    center: where.at ?? [where.area[0] / 2, where.area[1] / 2],
    color: engine.color,
  };
  const answer = await named(m, runPlugin(code, { kind: "command", id: command.id, input }));
  await penUp(engine);
  if (engine.doc !== doc) throw new Error("You switched notes before it finished, so nothing was changed.");
  if (engine.state.selection) engine.select(null); // its strokes may be about to change under it
  try {
    return applyEdits(doc, given, answer, m.permissions.includes("edit"));
  } catch (e) {
    throw new Error(`${m.name}: ${e instanceof Error ? e.message : e}`);
  }
}
