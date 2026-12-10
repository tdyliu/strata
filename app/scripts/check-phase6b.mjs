// Phase 6b native smoke check over CDP (pnpm tauri dev with remote debugging on 9222).
//   node scripts/check-phase6b.mjs [http://127.0.0.1:9222] [screenshot-dir]
// In a new note: inserts an image, adds a text box and a sticky, moves them with the lasso,
// turns ink into an image, saves, reopens, exports a Strata PDF and reopens that; checks the
// objects' kinds at each step. Cleans up the files it wrote.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "./cdp.mjs";

const [endpoint, shots] = process.argv.slice(2);
const { send, evaluate, sleep } = await connect(endpoint);
const results = {};
const ok = (name, pass, detail) => (results[name] = pass ? "ok" : `FAIL ${JSON.stringify(detail)}`);
const shot = async (name) => {
  if (!shots) return;
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${shots}/${name}.png`, Buffer.from(data, "base64"));
};
const T = "window.__strataTabs";
const E = "window.__strata";
const kinds = (tab) => evaluate(`${tab}.doc.items(0).toArray().map((m) => m.get("kind")).sort().join(",")`);
const written = [];

// 1. A new note, an image (a small red PNG), a text box and a sticky.
// Ctrl+N, as a person would: makes the note and leaves the library.
const key = (type) => send("Input.dispatchKeyEvent", { type, key: "n", code: "KeyN", windowsVirtualKeyCode: 78, modifiers: 2 });
await key("keyDown");
await key("keyUp");
await sleep(800);
await evaluate(`window.__chk = ${T}.active.id`);
const TAB = `${T}.list.find((t) => t.id === window.__chk)`;
await evaluate(`(async () => {
  const c = new OffscreenCanvas(64, 48); const g = c.getContext("2d"); g.fillStyle = "#c00"; g.fillRect(0, 0, 64, 48);
  const url = performance.getEntriesByType("resource").map((r) => r.name).find((n) => n.includes("/src/lib/items/insert.ts")) ?? "/src/lib/items/insert.ts";
  const { insertImages } = await import(url);
  await insertImages(${E}, ${TAB}.files, [await c.convertToBlob({ type: "image/png" })]);
})()`);
await evaluate(`${E}.addTextBox("Checked")`);
await evaluate(`(() => { ${E}.addSticky("#FFE58A"); ${E}.endEdit("Sticky", ${E}.state.editing.style); })()`);
await sleep(300);
ok("inserts image, text and sticky", (await kinds(TAB)) === "image,sticky,text", await kinds(TAB));
await shot("objects");

// 2. Lasso-select everything and move it 40 units right.
const before = await evaluate(`${TAB}.doc.items(0).toArray().map((m) => m.get("x"))`);
await evaluate(`(() => { const ids = ${TAB}.doc.items(0).toArray().map((m) => m.get("id")); ${E}.select({ page: 0, ids: [], items: ids }); })()`);
const picked = await evaluate(`${E}.state.selectedItems.length`);
// The drag's end state, written the way a pointer drag leaves it, then committed.
await evaluate(`(() => { const e = ${E}; e.sel.xf = new Float32Array([1, 0, 0, 0, 1, 0, 40, 0, 1]); e.commitSelection(); })()`);
await sleep(200);
const after = await evaluate(`${TAB}.doc.items(0).toArray().map((m) => m.get("x"))`);
ok("lasso selects the objects", picked === 3, { picked });
ok("lasso moves the objects", after.every((x, i) => Math.abs(x - before[i] - 40) < 0.01), { before, after });
await evaluate(`${E}.select(null)`);

// 3. Draw a stroke, select it, turn it into an image.
const { cx, cy } = await evaluate(`(() => { const r = ${E}.canvas.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 3 }; })()`);
await evaluate(`${E}.set({ tool: "pen" })`);
const ev = (type, x, y, buttons) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1, pointerType: "pen", force: 0.5 });
await ev("mousePressed", cx - 80, cy, 1);
for (let i = 1; i <= 12; i++) (await ev("mouseMoved", cx - 80 + i * 12, cy + Math.sin(i / 2) * 12, 1), await sleep(8));
await ev("mouseReleased", cx + 64, cy, 0);
await sleep(200);
await evaluate(`(async () => { const s = ${TAB}.doc.strokes(0); ${E}.select({ page: 0, ids: [s.get(s.length - 1).get("id")] }); await ${E}.toImage(${TAB}.files); ${E}.select(null); })()`);
ok("ink becomes an image", (await kinds(TAB)) === "image,image,sticky,text" && (await evaluate(`${TAB}.doc.strokes(0).length`)) === 0, await kinds(TAB));
await shot("to-image");

// 4. Save, close, reopen.
ok("saves", await evaluate(`${T}.save(${TAB})`), { error: await evaluate(`${TAB}.error`) });
const path = await evaluate(`${TAB}.path`);
written.push(path);
await evaluate(`${T}.close(${TAB})`);
await sleep(300);
await evaluate(`${T}.openPaths([${JSON.stringify(path)}])`);
await sleep(1000);
const RE = `${T}.list.find((t) => t.path === ${JSON.stringify(path)})`;
ok("reopens with its objects", (await kinds(RE)) === "image,image,sticky,text", await kinds(RE));
ok("reopens with the image assets", await evaluate(`${RE}.doc.items(0).toArray().filter((m) => m.get("kind") === "image").every((m) => ${RE}.files.has("assets/" + m.get("asset") + "." + (m.get("ext") ?? "png")))`), {});

// 5. Export a Strata PDF and open it. Modules come from the URLs the app loaded: after HMR
// they carry ?t=, and a bare import would make a second, empty registry.
const pdfPath = path.replace(/\.[^.\\/]+$/, "") + "-check.pdf";
written.push(pdfPath);
const exported = await evaluate(`(async () => {
  const url = performance.getEntriesByType("resource").map((r) => r.name).find((n) => n.includes("/src/lib/export/registry.ts"));
  const { exporters } = await import(url);
  const e = exporters().find((x) => x.id === "strata.pdf");
  return ${T}.exportTab(${RE}, e, { ...(e.defaults ?? {}) }, [0], ${JSON.stringify(pdfPath)});
})()`);
ok("exports a Strata PDF", exported === true && readFileSync(pdfPath).subarray(0, 5).toString() === "%PDF-", { error: await evaluate(`${RE}.error`) });
await evaluate(`${T}.close(${RE})`);
await evaluate(`${T}.openPaths([${JSON.stringify(pdfPath)}])`);
await sleep(1500);
const PE = `${T}.list.find((t) => t.path === ${JSON.stringify(pdfPath)})`;
ok("Strata PDF reopens with its objects", (await kinds(PE)) === "image,image,sticky,text", { kinds: await kinds(PE), notice: await evaluate(`${PE}?.notice`) });
await shot("pdf-reopened");
await evaluate(`${T}.close(${PE})`);

for (const f of written) rmSync(f, { force: true });
console.log(JSON.stringify(results, null, 2));
process.exit(Object.values(results).every((v) => v === "ok") ? 0 : 1);
