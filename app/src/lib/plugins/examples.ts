/** The example plugins in `app/plugins/`, bundled as source so they install with no download. */
import { makePackage, type PluginPackage } from "./manifest";

const manifests = import.meta.glob<string>("../../../plugins/*/plugin.json", { query: "?raw", import: "default", eager: true });
const codes = import.meta.glob<string>("../../../plugins/*/main.js", { query: "?raw", import: "default", eager: true });

export const examples: PluginPackage[] = Object.entries(manifests).map(([path, json]) => makePackage(json, codes[path.replace("plugin.json", "main.js")] ?? ""));
