// Phase 10a performance check over CDP (native WebView2 build; page-level CDP only).
//   node scripts/perf-10k.mjs http://127.0.0.1:9222 out-dir
// Three notes, each made fresh and moved to Strata's bin at the end:
//   page:   one A4 page, 10,000 fineliner strokes
//   canvas: infinite canvas, 10,000 strokes spread over 20 x 20 screens
//   pages:  120 A4 pages x 300 strokes (also saved, closed and reopened to time the open)
// Per case: frame times while drawing, panning and zooming; erase and undo to the next frame;
// a forced full rebuild; stamp bytes held; JS heap.
import { writeFileSync, mkdirSync } from "node:fs";
import { connect } from "./cdp.mjs";

const endpoint = process.argv[2] ?? "http://127.0.0.1:9222";
const out = process.argv[3] ?? ".";
mkdirSync(out, { recursive: true });
const { send, evaluate, newNote, sleep } = await connect(endpoint);
const paths = [];
/** Tabs this script opened; their paths are read at the end, after autosave has named them. */
const tabIds = [];
const results = [];

const pen = (type, x, y, force) =>
  send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "pen", force });

/** Draws one real stroke, then fills pages with copies of it (offset, in batches of one undo step each). */
const fill = (layout) =>
  evaluate(`(async () => {
    const e = window.__strata, doc = e.doc;
    const seed = e.page.strokes.at(-1);
    const L = ${JSON.stringify(layout)};
    for (const [page, n, w, h] of L) {
      for (let b = 0; b < n; b += 500) {
        const batch = [];
        for (let i = b; i < Math.min(n, b + 500); i++) {
          const dx = ((i * 7919) % 1000) / 1000 * w - seed.bbox[0], dy = ((i * 104729) % 1000) / 1000 * h - seed.bbox[1];
          const pts = seed.points.slice();
          for (let k = 0; k < pts.length; k += 6) { pts[k] += dx; pts[k + 1] += dy; }
          batch.push({ ...seed, points: pts });
        }
        doc.addStrokes(page, batch);
        await new Promise((r) => setTimeout(r));
      }
    }
    // Drop the undo history so undo below only undoes the erase.
    doc.undo.clear();
    return doc.pages.toArray().reduce((s, p) => s + p.get("strokes").length, 0);
  })()`);

const frameStats = (d) => {
  d.sort((a, b) => a - b);
  return { frames: d.length, p50: +d[d.length >> 1].toFixed(2), p95: +d[Math.floor(d.length * 0.95)].toFixed(2), worst: +d[d.length - 1].toFixed(2) };
};

/** rAF deltas while `move(t)` changes the view (ms since start), for `ms`. */
const frames = async (ms, move) =>
  frameStats(
    await evaluate(`new Promise((done) => {
      const e = window.__strata, v0 = e.view, d = [], move = ${move};
      let last = performance.now(), t0 = last;
      const step = (now) => {
        d.push(now - last); last = now;
        e.setView(move(v0, now - t0));
        if (now - t0 < ${ms}) requestAnimationFrame(step);
        else { e.setView(v0); d.shift(); done(d); }
      };
      requestAnimationFrame(step);
    })`),
  );

/** rAF deltas while a real pen stroke is drawn across the screen. */
const drawFrames = async () => {
  const { w, h } = await evaluate(`({ w: innerWidth, h: innerHeight })`);
  await evaluate(`(() => { window.__d = []; let last = performance.now(); window.__run = true;
    const step = (now) => { window.__d.push(now - last); last = now; if (window.__run) requestAnimationFrame(step); };
    requestAnimationFrame(step); })()`);
  await pen("mousePressed", w * 0.3, h * 0.5, 0.4);
  for (let k = 1; k <= 120; k++) await pen("mouseMoved", w * 0.3 + k * (w * 0.4 / 120), h * 0.5 + Math.sin(k / 8) * 40, 0.5);
  await pen("mouseReleased", w * 0.7, h * 0.5, 0);
  const d = await evaluate(`(() => { window.__run = false; const d = window.__d; d.shift(); return d; })()`);
  return frameStats(d);
};

/** ms from an action to the next presented frame (plus a GL finish, so GPU work counts). */
const toFrame = (action) =>
  evaluate(`new Promise((done) => {
    const e = window.__strata, t0 = performance.now();
    ${action};
    requestAnimationFrame(() => requestAnimationFrame(() => e.renderer.gpu.finish().then(() => done(+(performance.now() - t0).toFixed(2)))));
  })`);

const measure = async (name) => {
  await sleep(1500); // settle
  const r = { case: name };
  r.strokes = await evaluate(`window.__strata.doc.pages.toArray().reduce((s, p) => s + p.get("strokes").length, 0)`);
  r.draw = await drawFrames();
  await sleep(800);
  r.pan = await frames(3000, `(v, t) => ({ ...v, x: v.x + Math.sin(t / 300) * 300, y: v.y - t / 10 })`);
  await sleep(800);
  r.zoom = await frames(3000, `(v, t) => { const s = v.scale * (0.2 + 0.9 * (1 + Math.sin(t / 400))); const cx = innerWidth / 2, cy = innerHeight / 2; return { ...v, scale: s, x: cx - (cx - v.x) * s / v.scale, y: cy - (cy - v.y) * s / v.scale }; }`);
  await sleep(1500);
  r.rebuildMs = await evaluate(`(async () => { const e = window.__strata; e.layerDirty = true; const t0 = performance.now(); e.render(); await e.renderer.gpu.finish(); return +(performance.now() - t0).toFixed(2); })()`);
  await sleep(500);
  const victim = await evaluate(`(() => { const e = window.__strata; const i = e.pages.findIndex((p) => p.strokes.length && p === e.page); const pg = e.pages[i >= 0 ? i : 0]; return [i >= 0 ? i : 0, pg.strokes[pg.strokes.length >> 1].id]; })()`);
  r.eraseMs = await toFrame(`e.doc.deleteStrokes(${victim[0]}, [${JSON.stringify(victim[1])}])`);
  await sleep(300);
  r.undoMs = await toFrame(`e.undo()`);
  await sleep(300);
  r.heapMB = await evaluate(`+((performance.memory?.usedJSHeapSize ?? 0) / 2 ** 20).toFixed(1)`);
  r.stampMB = await evaluate(`+(window.__strata.pages.reduce((s, p) => s + p.strokes.reduce((a, x) => a + x.stamps.byteLength, 0), 0) / 2 ** 20).toFixed(1)`);
  writeFileSync(`${out}/${name}.png`, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  console.log(JSON.stringify(r));
  results.push(r);
};

const seedStroke = async () => {
  await evaluate(`window.__strataBrushes.active = "strata.fineliner"`);
  await sleep(100);
  const { w, h } = await evaluate(`({ w: innerWidth, h: innerHeight })`);
  await pen("mousePressed", w / 2 - 40, h / 2, 0.4);
  for (let k = 1; k <= 20; k++) await pen("mouseMoved", w / 2 - 40 + k * 4, h / 2 + Math.sin(k / 3) * 12, 0.5);
  await pen("mouseReleased", w / 2 + 40, h / 2, 0);
  await sleep(200);
};

const track = async () => tabIds.push(await evaluate(`window.__strataTabs.active?.id`));

try {
  // Page: one A4 page, 10,000 strokes.
  await newNote();
  await seedStroke();
  await fill([[0, 9999, 700, 1050]]);
  await evaluate(`window.__strata.setView(window.__strata.fitView())`);
  await measure("page");
  await track();

  // Canvas: infinite paper, 10,000 strokes over 20 x 20 screens.
  await newNote();
  await evaluate(`window.__strata.doc.setSetup({ paper: "infinite" })`);
  await sleep(200);
  await seedStroke();
  const { w, h } = await evaluate(`({ w: innerWidth, h: innerHeight })`);
  await fill([[0, 9999, 20 * w, 20 * h]]);
  await measure("canvas");
  await evaluate(`(() => { const e = window.__strata; e.setView({ ...e.view, scale: e.view.scale / 20 }); })()`);
  await measure("canvas-zoomed-out");
  await track();

  // Pages: 120 A4 pages x 300 strokes, then saved, closed and reopened.
  await newNote();
  await evaluate(`(() => { const d = window.__strata.doc; for (let i = 1; i < 120; i++) d.addPage(i); })()`);
  await sleep(300);
  await seedStroke();
  await fill(Array.from({ length: 120 }, (_, i) => [i, i === 0 ? 299 : 300, 700, 1050]));
  await measure("pages");
  const path = await evaluate(`(async () => { const t = window.__strataTabs; await t.save(t.active); return t.active.path; })()`);
  await evaluate(`window.__strataTabs.close(window.__strataTabs.active)`);
  await sleep(1000);
  const heap0 = await evaluate(`(performance.memory?.usedJSHeapSize ?? 0) / 2 ** 20`);
  const openMs = await evaluate(`new Promise((done) => {
    const t0 = performance.now();
    window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "open-paths", payload: [${JSON.stringify(path)}] });
    const poll = () => {
      const t = window.__strataTabs.active;
      if (t?.path === ${JSON.stringify(path)} && window.__strata?.doc === t.doc) requestAnimationFrame(() => window.__strata.renderer.gpu.finish().then(() => done(+(performance.now() - t0).toFixed(1))));
      else setTimeout(poll, 5);
    };
    poll();
  })`);
  await sleep(1500);
  const heap1 = await evaluate(`(performance.memory?.usedJSHeapSize ?? 0) / 2 ** 20`);
  const open = { case: "pages-open", openMs, heapGrowthMB: +(heap1 - heap0).toFixed(1) };
  console.log(JSON.stringify(open));
  results.push(open);
  paths.push(path);
} finally {
  writeFileSync(`${out}/perf-10k.json`, JSON.stringify(results, null, 2));
  await evaluate(`(async () => {
    const tabs = window.__strataTabs, ids = ${JSON.stringify(tabIds)}, paths = ${JSON.stringify(paths)}.filter(Boolean);
    for (const t of [...tabs.list]) {
      if (!ids.includes(t.id) && !paths.includes(t.path)) continue;
      await tabs.save(t); // a note never autosaved yet gets its file, so it can be binned
      if (t.path && !paths.includes(t.path)) paths.push(t.path);
      await tabs.close(t);
    }
    if (paths.length) await window.__strataLibrary.trash(paths);
  })()`).catch((e) => console.error("cleanup:", e.message));
  process.exit(0);
}
