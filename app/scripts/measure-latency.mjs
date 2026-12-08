// Drives synthetic pen strokes through the web view's real input path (CDP
// Input.dispatchMouseEvent, pointerType "pen") and reads Strata's latency meter.
//
// Measures event timestamp -> GPU submit inside the web view. It does not include
// digitizer/driver time before the event or display scanout after the submit.
// Uses page-level CDP only, so it works with WebView2 and Android WebView alike.
//
// Windows (WebView2):
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"
//   ..\target\debug\strata.exe
//   node scripts/measure-latency.mjs http://127.0.0.1:9222
// Android (debug build; the WebView is inspectable):
//   adb forward tcp:9333 localabstract:webview_devtools_remote_$(adb shell pidof app.strata.notes)
//   node scripts/measure-latency.mjs http://127.0.0.1:9333
//
// Optional second argument: number of existing strokes to preload (stress).

const endpoint = process.argv[2] ?? "http://127.0.0.1:9222";
const preload = Number(process.argv[3] ?? 0);
const HZ = 240;

const targets = await (await fetch(`${endpoint}/json/list`)).json();
const target = targets.find((t) => t.type === "page" && !t.url.startsWith("devtools"));
if (!target) throw new Error(`no page target at ${endpoint}`);

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((ok, fail) => {
  ws.onopen = ok;
  ws.onerror = fail;
});
let nextId = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  msg.error ? p.fail(new Error(msg.error.message)) : p.ok(msg.result);
};
const send = (method, params = {}) =>
  new Promise((ok, fail) => {
    const id = ++nextId;
    pending.set(id, { ok, fail });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};

for (let i = 0; !(await evaluate(`"__strata" in window`)); i++) {
  if (i > 50) throw new Error("Strata engine not found on page");
  await new Promise((r) => setTimeout(r, 100));
}

const { w, h } = await evaluate(`({ w: innerWidth, h: innerHeight })`);
if (preload) {
  await evaluate(`(() => {
    const c = window.__strata.canvas;
    const fire = (type, x, y) => c.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: "mouse", clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1, bubbles: true }));
    for (let i = 0; i < ${preload}; i++) {
      const y = 80 + ((i * 7) % (innerHeight - 160));
      const x = 120 + ((i * 13) % 200);
      fire("pointerdown", x, y);
      for (let k = 1; k <= 12; k++) fire("pointermove", x + k * 25, y + Math.sin(k + i) * 12);
      fire("pointerup", x + 300, y);
    }
  })()`);
}
await evaluate(`window.__strata.latency.reset()`);

const sleepUntil = (t) => {
  while (performance.now() < t);
};
const pen = (type, x, y, force) =>
  send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: "left",
    buttons: type === "mouseReleased" ? 0 : 1,
    clickCount: 1,
    pointerType: "pen",
    force,
    tiltX: 20,
    tiltY: 0,
  });

for (let s = 0; s < 8; s++) {
  const y0 = 120 + s * ((h - 240) / 8);
  let t = performance.now();
  await pen("mousePressed", 150, y0, 0.3);
  for (let i = 1; i <= HZ; i++) {
    t += 1000 / HZ;
    sleepUntil(t);
    await pen("mouseMoved", 150 + (i / HZ) * (w - 300), y0 + Math.sin(i / 12) * 30, 0.3 + 0.6 * Math.sin((i / HZ) * Math.PI));
  }
  await pen("mouseReleased", w - 150, y0, 0);
}

const stats = await evaluate(`({ ...window.__strata.latency.stats(), desynchronized: window.__strata.renderer.desynchronized,
  strokes: window.__strata.page.strokes.length, chrome: navigator.userAgent.match(/Chrome\\/[\\d.]+/)?.[0], dpr: devicePixelRatio })`);
console.log(JSON.stringify(stats, null, 2));
ws.close();
