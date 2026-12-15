/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
/**
 * Offline web app (docs/WEB-APP.md): the whole build is cached at install, so Strata opens with no
 * connection. A new version installs in the background and takes over at the next launch.
 */
import { base, build, files, version } from "$service-worker";

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE = `strata-${version}`;
const ASSETS = new Set([...build, ...files]);
/** The one page (the static build's fallback), cached to open offline. */
const SHELL = `${base}/`;

sw.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll([SHELL, ...ASSETS])));
});

sw.addEventListener("activate", (e) => {
  // The previous version's cache stays one more round: a page still open on it may load a chunk
  // it hasn't needed yet. Anything older goes.
  e.waitUntil(
    caches.keys().then(async (keys) => {
      const old = keys.filter((k) => k.startsWith("strata-") && k !== CACHE).sort();
      for (const k of old.slice(0, -1)) await caches.delete(k);
    }),
  );
});

// "Reload to update" in the app: take over now instead of waiting for every window to close.
sw.addEventListener("message", (e) => {
  if (e.data === "skip-waiting") void sw.skipWaiting();
});

sw.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== sw.location.origin) return; // signaling, sign-in, fonts from elsewhere: the network
  e.respondWith(
    (async () => {
      // Build files: from the cache (any version that has them).
      if (ASSETS.has(url.pathname)) {
        const hit = await caches.match(e.request);
        if (hit) return hit;
      }
      // Pages (the app is one page, /join included): the network first, the cached shell offline.
      try {
        return await fetch(e.request);
      } catch (err) {
        if (e.request.mode === "navigate") {
          const hit = (await caches.open(CACHE).then((c) => c.match(SHELL))) ?? (await caches.match(SHELL));
          if (hit) return hit;
        }
        throw err;
      }
    })(),
  );
});
