// Phase 4 performance check over CDP (WebView2 or Android WebView, page-level CDP only).
//   node scripts/perf-brushes.mjs http://127.0.0.1:9222 out-dir
// 1. Draws one stroke with every built-in brush and saves brushes.png.
// 2. 2,000 airbrush strokes, then frame times while panning.
// 3. CPU throttled 4x: CPU time per pen pointer event, stamps per 300-unit pen stroke,
//    and JS heap + stamp buffer bytes for 10,000 pen strokes.
import { writeFileSync, mkdirSync } from "node:fs";

const endpoint = process.argv[2] ?? "http://127.0.0.1:9222";
const out = process.argv[3] ?? ".";
mkdirSync(out, { recursive: true });

const targets = await (await fetch(`${endpoint}/json/list`)).json();
const target = targets.find((t) => t.type === "page" && !t.url.startsWith("devtools"));
if (!target) throw new Error(`no page target at ${endpoint}`);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = fail)));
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (let i = 0; !(await evaluate(`"__strata" in window`)); i++) {
  if (i > 100) throw new Error("Strata engine not found on page");
  await sleep(100);
}
const newNote = async () => {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "n", code: "KeyN", modifiers: 2, windowsVirtualKeyCode: 78 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "n", code: "KeyN", modifiers: 2, windowsVirtualKeyCode: 78 });
  await sleep(400);
  created.push(await evaluate(`window.__strataTabs.active?.id`));
};
/** Tabs this script opened: closed and moved to Strata's bin at the end, so the notes folder stays clean. */
const created = [];
const use = async (id) => {
  await evaluate(`window.__strataBrushes.active = ${JSON.stringify(id)}`);
  await sleep(60); // the page's $effect pushes the def into the engine
};
const pen = (type, x, y, force) =>
  send("Input.dispatchMouseEvent", {
    type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1,
    pointerType: "pen", force, tiltX: 20, tiltY: 0,
  });
const result = {};

// 1. Every built-in brush, one stroke each.
await newNote();
const { w, h } = await evaluate(`({ w: innerWidth, h: innerHeight })`);
const ids = await evaluate(`window.__strataBrushes.sets[0].brushes.map((b) => b.id)`);
const drawn = ids.filter((id) => !id.includes("eraser"));
for (const [i, id] of drawn.entries()) {
  await use(id);
  const y = 70 + i * ((h - 140) / drawn.length), x0 = w / 2 - h * 0.3, span = h * 0.6;
  await pen("mousePressed", x0, y, 0.2);
  for (let k = 1; k <= 60; k++) await pen("mouseMoved", x0 + k * (span / 60), y + Math.sin(k / 6) * 10, 0.2 + 0.7 * Math.sin((k / 60) * Math.PI));
  await pen("mouseReleased", x0 + span, y, 0);
}
await sleep(300);
writeFileSync(`${out}/brushes.png`, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
result.brushes = drawn.length;

// Synthetic strokes in-page (fast preload); returns ms of CPU per event.
const preload = (n, pointerType) =>
  evaluate(`(() => {
    const c = window.__strata.canvas;
    let t = 0, ev = 0;
    c.setPointerCapture = () => {}; // synthetic pointer ids are unknown to the browser
    const fire = (type, x, y, p) => {
      const t0 = performance.now();
      c.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "${pointerType}", clientX: x, clientY: y, pressure: p, buttons: type === "pointerup" ? 0 : 1, bubbles: true }));
      t += performance.now() - t0; ev++;
    };
    for (let i = 0; i < ${n}; i++) {
      const y = 80 + ((i * 7) % (innerHeight - 160)), x = innerWidth / 2 - 150 + ((i * 13) % 100) - 50;
      fire("pointerdown", x, y, 0.4);
      for (let k = 1; k <= 12; k++) fire("pointermove", x + k * 25, y + Math.sin(k + i) * 12, 0.3 + k / 30);
      fire("pointerup", x + 300, y, 0);
    }
    return t / ev;
  })()`);
const frames = (ms) =>
  evaluate(`new Promise((done) => {
    const e = window.__strata, v0 = e.view, d = [];
    let last = performance.now(), t0 = last;
    const step = (now) => {
      d.push(now - last); last = now;
      e.setView({ ...v0, x: v0.x + Math.sin((now - t0) / 300) * 200, y: v0.y + (now - t0) / 20 });
      if (now - t0 < ${ms}) requestAnimationFrame(step);
      else { e.setView(v0); d.shift(); d.sort((a, b) => a - b); done({ frames: d.length, median: d[d.length >> 1], p95: d[Math.floor(d.length * 0.95)], worst: d[d.length - 1] }); }
    };
    requestAnimationFrame(step);
  })`);

// 2. 2,000 airbrush strokes, frame time while panning.
await newNote();
await use("strata.airbrush");
await preload(2000, "mouse");
await sleep(500);
result.airbrushPan = await frames(3000);

// 3. Low-end: CPU throttled 4x.
await send("Emulation.setCPUThrottlingRate", { rate: 4 });
await newNote();
await use("strata.fineliner");
result.penEventMs4x = await preload(200, "pen");
result.stampsPer300 = await evaluate(`(() => {
  const s = window.__strata.page.strokes, last = s[s.length - 1];
  return { count: last.count, ribbon: last.ribbon, worldLength: last.bbox[2] - last.bbox[0], scale: window.__strata.view.scale };
})()`);
await send("Emulation.setCPUThrottlingRate", { rate: 1 });
await newNote();
await use("strata.fineliner");
await send("HeapProfiler.collectGarbage").catch(() => {});
const heap0 = await evaluate(`performance.memory?.usedJSHeapSize ?? 0`);
await preload(10000, "pen");
await send("HeapProfiler.collectGarbage").catch(() => {});
result.pen10k = await evaluate(`(() => {
  const s = window.__strata.page.strokes;
  const stampBytes = s.reduce((a, x) => a + x.count * 6 * 4, 0);
  return { strokes: s.length, heapMB: (performance.memory.usedJSHeapSize - ${heap0}) / 2 ** 20, stampMB: stampBytes / 2 ** 20 };
})()`);
result.pen10k.totalMB = result.pen10k.heapMB + result.pen10k.stampMB; // GPU buffers hold the same stamps
result.ua = await evaluate(`navigator.userAgent.match(/Chrome\\/[\\d.]+/)?.[0]`);
console.log(JSON.stringify(result, null, 2));
// Clean up: close our tabs (autosave finishes first) and move their files to Strata's bin.
await evaluate(`(async () => {
  const tabs = window.__strataTabs, ids = ${JSON.stringify(created)};
  const paths = [];
  for (const t of [...tabs.list]) {
    if (!ids.includes(t.id)) continue;
    if (await tabs.close(t) && t.path) paths.push(t.path);
  }
  if (paths.length) await window.__strataLibrary.trash(paths);
})()`);
ws.close();
