// Drives synthetic pen strokes through the browser's real input path (CDP
// Input.dispatchMouseEvent, pointerType "pen") and reads Strata's latency meter.
//
// Measures event timestamp → GPU submit inside the web view. It does not include
// digitizer/driver time before the event or display scanout after the submit.
//
// Windows (WebView2):
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"
//   ..\target\debug\strata.exe
//   node scripts/measure-latency.mjs http://127.0.0.1:9222
// Android (debuggable build, WebView remote debugging enabled):
//   adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>
//   node scripts/measure-latency.mjs http://127.0.0.1:9222
//
// Optional second argument: number of existing strokes to preload (stress).
import { chromium } from "@playwright/test";

const endpoint = process.argv[2] ?? "http://127.0.0.1:9222";
const preload = Number(process.argv[3] ?? 0);
const HZ = 240;

const browser = await chromium.connectOverCDP(endpoint);
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools"));
if (!page) throw new Error("no page found at " + endpoint);
await page.waitForFunction(() => "__strata" in window);
const cdp = await page.context().newCDPSession(page);

const { w, h } = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
if (preload) {
  await page.evaluate((n) => {
    const e = window.__strata;
    const c = e.canvas;
    const fire = (type, x, y) =>
      c.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: "mouse", clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, bubbles: true }));
    for (let i = 0; i < n; i++) {
      const y = 80 + ((i * 7) % (innerHeight - 160));
      const x = 120 + ((i * 13) % 200);
      fire("pointerdown", x, y);
      for (let k = 1; k <= 12; k++) fire("pointermove", x + k * 25, y + Math.sin(k + i) * 12);
      fire("pointerup", x + 300, y);
    }
  }, preload);
}
await page.evaluate(() => window.__strata.latency.reset());

const sleepUntil = (t) => {
  while (performance.now() < t);
};
const send = (type, x, y, force) =>
  cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "pen", force, tiltX: 20, tiltY: 0 });

for (let s = 0; s < 8; s++) {
  const y0 = 120 + s * ((h - 240) / 8);
  let t = performance.now();
  await send("mousePressed", 150, y0, 0.3);
  for (let i = 1; i <= HZ; i++) {
    t += 1000 / HZ;
    sleepUntil(t);
    const x = 150 + (i / HZ) * (w - 300);
    await send("mouseMoved", x, y0 + Math.sin(i / 12) * 30, 0.3 + 0.6 * Math.sin((i / HZ) * Math.PI));
  }
  await send("mouseReleased", w - 150, y0, 0);
}

const stats = await page.evaluate(() => ({ ...window.__strata.latency.stats(), desync: window.__strata.renderer.desynchronized, strokes: window.__strata.page.strokes.length, ua: navigator.userAgent }));
console.log(JSON.stringify(stats, null, 2));
await browser.close();
