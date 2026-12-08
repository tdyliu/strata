// Phase 5 performance check over CDP: dragging a 1,000-stroke selection.
//   node scripts/perf-lasso.mjs [http://127.0.0.1:9222]
// Draws 1,000 pen strokes, selects them all, drags the selection for 2 s while timing frames,
// then times the commit (one transaction plus re-stamping at pen-up). Target: frame p95 < 16.7 ms.
import { connect } from "./cdp.mjs";

const { evaluate, newNote, cleanup, sleep } = await connect(process.argv[2]);
await newNote();
await evaluate(`window.__strataBrushes.active = "strata.fineliner"`);
await sleep(60);
console.log(JSON.stringify(await evaluate(LASSO_DRAG()), null, 2));
await cleanup();

/** In-page: preload strokes, select all, drag with synthetic pointer events, report frame stats. */
function LASSO_DRAG() {
  return `new Promise(async (done) => {
    const e = window.__strata, c = e.canvas, r = c.getBoundingClientRect();
    c.setPointerCapture = () => {};
    e.set({ holdMs: 0 });
    const fire = (type, id, x, y) => c.dispatchEvent(new PointerEvent(type, {
      pointerId: id, pointerType: "pen", clientX: r.left + x, clientY: r.top + y, pressure: 0.5,
      button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1, bubbles: true }));
    for (let i = 0; i < 1000; i++) {
      const y = 80 + ((i * 7) % (innerHeight - 200)), x = innerWidth / 2 - 150 + ((i * 13) % 100) - 50;
      fire("pointerdown", 7, x, y);
      for (let k = 1; k <= 12; k++) fire("pointermove", 7, x + k * 20, y + Math.sin(k + i) * 12);
      fire("pointerup", 7, x + 240, y);
    }
    await new Promise((ok) => setTimeout(ok, 300));
    e.set({ tool: "lasso" });
    e.select({ page: e.state.page, ids: e.page.strokes.map((s) => s.id) });
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    const b = e.state.selection.box, o = e.pageOrigin(e.state.selection.page), v = e.view;
    const cx = (b.x0 + b.x1) / 2 + o[0], cy = (b.y0 + b.y1) / 2 + o[1];
    const sx = v.x + cx * v.scale, sy = v.y + cy * v.scale; // upright view
    fire("pointerdown", 8, sx, sy);
    const d = [];
    let last = performance.now();
    const t0 = last;
    const step = (now) => {
      d.push(now - last);
      last = now;
      fire("pointermove", 8, sx + Math.sin((now - t0) / 200) * 120, sy + (now - t0) / 40);
      if (now - t0 < 2000) return requestAnimationFrame(step);
      const c0 = performance.now();
      fire("pointerup", 8, sx, sy + 50);
      const commitMs = performance.now() - c0;
      d.shift();
      d.sort((a, b) => a - b);
      done({ strokes: e.state.selection.ids.length, frames: d.length, median: d[d.length >> 1], p95: d[Math.floor(d.length * 0.95)], worst: d[d.length - 1], commitMs,
        ua: navigator.userAgent.match(/Chrome\\/[\\d.]+/)?.[0] });
    };
    requestAnimationFrame(step);
  })`;
}
