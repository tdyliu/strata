/**
 * Web app updates. An installed web app has no address bar, so it can't be refreshed by hand, and a
 * new service worker would otherwise wait until every Strata window is gone (on an iPad, until the
 * app is swiped away). This checks for a new build whenever the app comes back to the screen, says
 * when one is ready, and swaps it in on request.
 */
import { version as APP_VERSION } from "../../../package.json";
import { version as BUILD } from "$app/environment";

export const appVersion = APP_VERSION;
/** SvelteKit's build id: the time this web build was made (ms), so builds between releases differ. */
export const buildTime = /^\d+$/.test(BUILD) ? new Date(+BUILD) : null;

export const webUpdate = $state({ ready: false });

let reg: ServiceWorkerRegistration | null = null;

function track(r: ServiceWorkerRegistration) {
  reg = r;
  const waiting = () => {
    if (r.waiting && navigator.serviceWorker.controller) webUpdate.ready = true;
  };
  waiting();
  r.addEventListener("updatefound", () => {
    const w = r.installing;
    w?.addEventListener("statechange", () => w.state === "installed" && waiting());
  });
}

/** Starts watching (web app only; the installed apps have their own updater). */
export function watchWebUpdates() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.ready.then(track).catch(() => {});
  const check = () => document.visibilityState === "visible" && void reg?.update().catch(() => {});
  document.addEventListener("visibilitychange", check);
  setInterval(check, 30 * 60_000);
}

let beforeReload: () => Promise<boolean> = async () => true;
/** The workspace saves open notes before a reload; false (a cancelled close) stops it. */
export const setBeforeReload = (f: () => Promise<boolean>) => (beforeReload = f);

/** Saves the open notes before the page goes elsewhere; false if the user cancelled. */
export const beforeLeaving = () => beforeReload();

/** Reloads, onto the new build if one is waiting, after the open notes are saved. */
export async function reloadApp() {
  if (!(await beforeReload())) return;
  const w = reg?.waiting;
  if (!w) return location.reload();
  navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
  w.postMessage("skip-waiting");
  setTimeout(() => location.reload(), 3000); // the swap never came: reload anyway
}
