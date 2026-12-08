// Phase 5 native smoke check over CDP, with real input events (pen, mouse, touch).
//   node scripts/check-phase5.mjs [http://127.0.0.1:9222] [screenshot-dir]
// Pen draws on the active layer; a lasso move then undo restores the points exactly;
// right-click opens the tool wheel; a two-finger tap undoes. Saves screenshots if a dir is given.
import { writeFileSync } from "node:fs";
import { connect } from "./cdp.mjs";

const [endpoint, shots] = process.argv.slice(2);
const { send, evaluate, newNote, cleanup, sleep } = await connect(endpoint);
const results = {};
const ok = (name, pass, detail) => (results[name] = pass ? "ok" : `FAIL ${JSON.stringify(detail)}`);
const shot = async (name) => {
  if (!shots) return;
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${shots}/${name}.png`, Buffer.from(data, "base64"));
};

await newNote();
const { cx, cy } = await evaluate(`(() => { const r = window.__strata.canvas.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
const pen = async (pts) => {
  const ev = (type, [x, y], buttons) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1, pointerType: "pen", force: 0.5 });
  await ev("mousePressed", pts[0], 1);
  for (const p of pts.slice(1)) {
    await ev("mouseMoved", p, 1);
    await sleep(8);
  }
  await ev("mouseReleased", pts.at(-1), 0);
  await sleep(150);
};
const strokes = `window.__strata.doc.pages.get(0).get("strokes")`;

// 1. Pen draws on the active layer.
const layer = await evaluate(`(() => { const e = window.__strata; const id = e.doc.addLayer(0); e.set({ activeLayer: id }); return id; })()`);
await sleep(100);
await pen(Array.from({ length: 16 }, (_, i) => [cx - 120 + i * 16, cy + Math.sin(i / 2) * 20]));
const drawn = await evaluate(`(() => { const s = ${strokes}; const m = s.get(s.length - 1); return { n: s.length, layer: m?.get("layer") }; })()`);
ok("pen draws on active layer", drawn.n === 1 && drawn.layer === layer, drawn);

// 2. Lasso move, then undo restores the points bit for bit.
const before = await evaluate(`Array.from(window.__strata.doc.pages.get(0).get("strokes").get(0).get("points"))`);
await evaluate(`window.__strata.set({ tool: "lasso" })`);
await pen(Array.from({ length: 25 }, (_, i) => [cx + Math.cos((i / 24) * Math.PI * 2) * 170, cy + Math.sin((i / 24) * Math.PI * 2) * 80]));
const picked = await evaluate(`window.__strata.state.selection?.ids.length ?? 0`);
await pen(Array.from({ length: 11 }, (_, i) => [cx + i * 10, cy + i * 5]));
await sleep(200);
const moved = await evaluate(`Array.from(${strokes}.get(0).get("points"))`);
await evaluate(`window.__strata.undo()`);
await sleep(100);
const restored = await evaluate(`Array.from(${strokes}.get(0).get("points"))`);
ok("lasso picks the stroke", picked === 1, { picked });
ok("lasso move changes points", JSON.stringify(moved) !== JSON.stringify(before), {});
ok("undo restores points exactly", JSON.stringify(restored) === JSON.stringify(before), {});
await evaluate(`window.__strata.select(null); window.__strata.set({ tool: "pen" })`);

// 3. Right-click opens the tool wheel.
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "right", buttons: 2, clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx, y: cy, button: "right", buttons: 0, clickCount: 1 });
await sleep(250);
ok("right-click opens the wheel", await evaluate(`!!document.querySelector('[aria-label="Tool wheel"]')`), {});
await shot("wheel");
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
await sleep(150);

// 4. Two-finger tap undoes the stroke.
const tp = (id, x, y) => ({ x, y, id, radiusX: 6, radiusY: 6, force: 1 });
await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [tp(1, cx - 40, cy + 120), tp(2, cx + 40, cy + 120)] });
await sleep(60);
await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await sleep(250);
ok("two-finger tap undoes", (await evaluate(`${strokes}.length`)) === 0, {});

// Screens for the design and accessibility review.
await evaluate(`window.__strata.redo()`);
await evaluate(`document.querySelector('.tool.layers')?.click()`);
await sleep(200);
await shot("layers");
await evaluate(`document.querySelector('.tool.layers')?.click(); document.querySelector('[aria-label="More colours"]')?.click()`);
await sleep(200);
await shot("colours");
await evaluate(`document.querySelector('[aria-label="More colours"]')?.click()`);

console.log(JSON.stringify(results, null, 2));
await cleanup();
process.exit(Object.values(results).every((r) => r === "ok") ? 0 : 1);
