// Phase 10c native checks: WebGPU renderer.
//
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"
//   ..\target\release\strata.exe        (or pnpm tauri dev)
//   node scripts/check-phase10c.mjs [http://127.0.0.1:9222] [out-dir]
//
// Checks: (a) Automatic picked a backend and says why (WebGL2 where it has a low-latency canvas;
// the rest of the checks then choose WebGPU explicitly); (b) the test scene drawn by both
// backends at full size matches (98% of pixels within 3/255); (c) the Renderer setting switches
// backend live, on one canvas, keeping the note; (d) a pen stroke draws under WebGPU (screenshot
// saved); (e) a lost device recovers on a new one; (f) a device that can't come back falls back
// to WebGL2 with the stroke kept. Restores the renderer pref and bins the note it made.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";

const endpoint = process.argv[2] ?? "http://127.0.0.1:9222";
const out = process.argv[3] ?? ".";
mkdirSync(out, { recursive: true });
const { send, evaluate, newNote, cleanup, sleep } = await connect(endpoint);
const results = {};
const ok = (name, pass, detail) => (results[name] = pass ? "ok" : `FAIL ${JSON.stringify(detail)}`);
const kind = () => evaluate(`window.__strata.renderer.gpu.kind`);
const setPref = async (v) => {
  await evaluate(`window.__strataLibrary.setPref("renderer", ${JSON.stringify(v)})`);
  for (let i = 0; i < 30 && (await kind()) !== (v === "webgl2" ? "webgl2" : "webgpu"); i++) await sleep(100);
};
const pen = (type, x, y) =>
  send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "pen", force: 0.6 });

const saved = await evaluate(`window.__strataLibrary.prefs.renderer`);
try {
  // (a)
  await setPref("auto");
  const st = await evaluate(`window.__strataGpu.status()`);
  ok("auto decides", st.using === (await kind()) && (st.using === "webgpu" || st.reason.length > 0), st);
  await setPref("webgpu");

  // (b)
  const share = await evaluate(`window.__strataGpu.compare(840, 620)`);
  ok("backends match", share !== null && share >= 0.98, share);

  // (c) + (d)
  await newNote();
  const box = await evaluate(`(() => { const r = window.__strata.canvas.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
  const [x0, y0] = [box[0] + box[2] * 0.3, box[1] + box[3] * 0.4];
  await pen("mousePressed", x0, y0);
  for (let i = 1; i <= 40; i++) await pen("mouseMoved", x0 + i * 6, y0 + Math.sin(i / 5) * 30);
  await pen("mouseReleased", x0 + 240, y0);
  await sleep(500);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, "phase10c-webgpu-stroke.png"), Buffer.from(shot.data, "base64"));
  const strokes = await evaluate(`window.__strata.state.strokes`);
  ok("stroke under WebGPU", strokes === 1, strokes);
  const canvas0 = await evaluate(`(window.__p10c = window.__strata.canvas, document.querySelectorAll("canvas.ink").length)`);
  await setPref("webgl2");
  const k1 = await kind();
  await setPref("webgpu");
  const k2 = await kind();
  const after = await evaluate(`({ n: document.querySelectorAll("canvas.ink").length, fresh: window.__strata.canvas !== window.__p10c, strokes: window.__strata.state.strokes })`);
  ok("live switch", canvas0 === 1 && k1 === "webgl2" && k2 === "webgpu" && after.n === 1 && after.fresh && after.strokes === 1, { k1, k2, after });

  // (e)
  const e = await evaluate(`(async () => {
    const g = window.__strata.renderer.gpu, d = g.device;
    d.destroy();
    for (let i = 0; i < 30 && g.device === d; i++) await new Promise((r) => setTimeout(r, 100));
    return { kind: window.__strata.renderer.gpu.kind, same: window.__strata.renderer.gpu === g, fresh: g.device !== d };
  })()`);
  ok("device loss recovers", e.kind === "webgpu" && e.same && e.fresh, e);

  // (f)
  const f = await evaluate(`(async () => {
    const g = window.__strata.renderer.gpu;
    g.again = async () => null;
    g.device.destroy();
    for (let i = 0; i < 30 && window.__strata.renderer.gpu === g; i++) await new Promise((r) => setTimeout(r, 100));
    return { kind: window.__strata.renderer.gpu.kind, strokes: window.__strata.state.strokes, status: window.__strataGpu.status() };
  })()`);
  ok("unrecoverable loss falls back", f.kind === "webgl2" && f.strokes === 1 && f.status.using === "webgl2", f);
} finally {
  await evaluate(`window.__strataLibrary.setPref("renderer", ${JSON.stringify(saved)})`).catch(() => {});
  await cleanup();
}
console.log(results);
process.exit(Object.values(results).every((v) => v === "ok") ? 0 : 1);
