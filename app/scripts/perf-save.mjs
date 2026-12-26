// Saving and opening one large note in the native app: total time, and the longest the page stood still.
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"; run a release build made with
//   VITE_STRATA_FIXTURE=1 pnpm tauri build --no-bundle --config '{"identifier":"app.strata.check"}'
//   (give that identity its own notes folder first: notes-dir.json in its config folder)
//   node scripts/perf-save.mjs [pages] [strokes per page]
import { connect } from "./cdp.mjs";

const [pages, per] = [Number(process.argv[2] ?? 60), Number(process.argv[3] ?? 330)];
const { evaluate, newNote, cleanup, sleep } = await connect();

/** Runs `action` while watching for gaps between timer ticks: a gap is time the pen would have waited. */
const watch = (action) =>
  evaluate(`(async () => {
    // Ticks leave idle time in between: the browser makes PNGs (thumbnails) only then.
    let worst = 0, last = performance.now();
    const tick = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; }, 4);
    await new Promise((r) => setTimeout(r, 50));
    worst = 0; last = performance.now();
    const t0 = performance.now();
    await (async () => { ${action} })();
    const total = performance.now() - t0;
    await new Promise((r) => setTimeout(r, 50));
    clearInterval(tick);
    return { total: Math.round(total), longestStall: Math.round(worst) };
  })()`);

try {
  await newNote();
  await evaluate(`(async () => {
    const d = window.__strata.doc, seedDef = window.__strataBrushes;
    window.__strataTabs.active.autosave = false;
    for (let i = 1; i < ${pages}; i++) d.addPage(i);
    const mk = (n) => {
      const points = [];
      const x0 = (n * 7919) % 640, y0 = (n * 104729) % 1000;
      for (let k = 0; k < 45; k++) points.push(x0 + k * 1.7 + Math.sin(k * n) * 0.4, y0 + Math.sin(k / 3) * 12, 0.4 + 0.2 * Math.sin(k / 5), 20 + (k % 7), 10 - (k % 5), k * 4.2);
      return points;
    };
    window.__mk = mk;
    let n = 1;
    for (let p = 0; p < ${pages}; p++) {
      const Y = d.strokes(p).constructor, M = d.pages.get(p).constructor;
      d.ydoc.transact(() => {
        const out = [];
        for (let i = 0; i < ${per}; i++, n++) {
          const m = new M();
          for (const [k, v] of Object.entries({ id: crypto.randomUUID(), brush: "pen", color: "#22282A", size: 2, pressure: { kind: "exp", k: 0 } })) m.set(k, v);
          m.set("points", new Uint8Array(Float32Array.from(mk(n)).buffer));
          out.push(m);
        }
        d.strokes(p).push(out);
      });
      await new Promise((r) => setTimeout(r));
    }
  })()`);
  const mb = await evaluate(`+(window.__strata.doc.encode().length / 1e6).toFixed(1)`);
  console.log(`note: ${pages} pages x ${per} strokes, ${mb} MB`);
  console.log("first save  ", await watch(`await window.__strataTabs.save(window.__strataTabs.active)`));
  for (let i = 0; i < 4; i++) {
    // One more stroke, as when writing.
    await evaluate(`(() => { const d = window.__strata.doc, a = d.strokes(0), m = a.get(0).clone(); d.ydoc.transact(() => { m.set("id", crypto.randomUUID()); a.push([m]); }); })()`);
    await sleep(700);
    console.log("next save   ", await watch(`await window.__strataTabs.save(window.__strataTabs.active)`));
  }
  const parts = await evaluate(`(async () => {
    const t = window.__strataTabs.active, r = {}, time = async (n, f) => { const a = performance.now(); const o = await f(); r[n] = Math.round(performance.now() - a); return o; };
    const doc = await time("encode", () => t.doc.encode());
    const body = await time("frame", () => { const o = new Uint8Array(doc.length + 9); o.set(doc, 9); return o; });
    const raw = await time("read file (IPC)", () => window.__TAURI_INTERNALS__.invoke("open_document", { path: t.path }));
    await time("inflate", async () => { const b = new Uint8Array(raw), n = new DataView(raw).getUint32(0, true), h = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + n))); r.fileMB = +(raw.byteLength / 1e6).toFixed(1); if (h.deflated) await new Response(new Blob([b.subarray(4 + n, 4 + n + h.doc)]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer(); });
    return r;
  })()`);
  console.log("parts       ", parts);
  const path = await evaluate(`window.__strataTabs.active.path`);
  for (let i = 0; i < 3; i++) {
    await evaluate(`window.__strataTabs.close(window.__strataTabs.active)`);
    await sleep(600);
    console.log("open        ", await watch(`await window.__strataTabs.openPaths([${JSON.stringify(path)}]); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));`));
    await sleep(500);
  }
  await evaluate(`(async () => { await window.__strataTabs.close(window.__strataTabs.active); await window.__strataLibrary.trash([${JSON.stringify(path)}]); })()`);
} finally {
  await cleanup();
}
