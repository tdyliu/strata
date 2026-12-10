/** Tool ids per guest permission. No imports, so the main page can use it without loading collaboration. */
import type { Perm } from "./keys";

/** Every tool id a guest might be denied (`+page.svelte` tools and `InsertMenu` entries). */
export const EDIT_TOOLS = ["pen", "eraser", "lasso", "text", "textbox", "sticky", "insert", "paste", "pages", "redact"] as const;
export type ToolId = (typeof EDIT_TOOLS)[number];

/** The tools a guest sees. The filter enforces the same rules on every peer; this only hides what would be refused. */
export function allowedTools(perms: Set<Perm>, role: "view" | "edit" | "member" | "none"): Set<ToolId> {
  if (role === "member") return new Set(EDIT_TOOLS);
  const out = new Set<ToolId>();
  if (role !== "edit") return out;
  if (perms.has("ink")) out.add("pen").add("eraser").add("lasso");
  if (perms.has("text")) out.add("text").add("textbox").add("sticky");
  if (perms.has("images")) out.add("insert").add("paste");
  if (perms.has("pages")) out.add("pages");
  if (perms.has("ink") && perms.has("others")) out.add("redact");
  return out;
}
