import { loadCollabPrefs } from "./settings";

/** The only way other code reaches the collab module: with collaboration off, nothing of it loads. */
export async function loadCollab(): Promise<typeof import("./index") | null> {
  if (loadCollabPrefs().mode === "off") return null;
  return import("./index");
}
