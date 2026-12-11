// Tauri doesn't have a Node.js server to do proper SSR
// so we use adapter-static with a fallback to index.html to put the site in SPA mode
// See: https://svelte.dev/docs/kit/single-page-apps
// See: https://v2.tauri.app/start/frontend/sveltekit/ for more info
export const ssr = false;

import { prepareGpu, type RendererPref } from "$lib/ink/gpu/pick";

/** The drawing backend is settled before the first canvas exists (WebGPU hands out its device by promise). */
export async function load() {
  let pref: RendererPref = "auto";
  try {
    pref = JSON.parse(localStorage.getItem("strata.library") ?? "{}").renderer ?? "auto";
  } catch {
    // unreadable prefs: the default
  }
  await prepareGpu(pref);
}
