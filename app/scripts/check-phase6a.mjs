// Phase 6a native smoke check over CDP (pnpm tauri dev with remote debugging on 9222).
//   node scripts/check-phase6a.mjs [http://127.0.0.1:9222] [screenshot-dir]
// Opens a fixture PDF from disk, draws with the pen, saves it as a Strata PDF, reopens it and
// checks the ink came back editable; exports all three PDF modes and an OpenRaster file through
// the real file writers, and checks the redacted copy has no text left.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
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

const dir = join(tmpdir(), "strata-check-6a");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const src = await PDFDocument.create();
const font = await src.embedFont(StandardFonts.Helvetica);
for (const t of ["Secret 12345", "Page two"]) src.addPage([612, 792]).drawText(t, { x: 72, y: 700, size: 24, font });
const file = join(dir, "Worksheet.pdf");
writeFileSync(file, await src.save());

const text = async (bytes) => {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const pdf = await task.promise;
  let s = "";
  for (let i = 1; i <= pdf.numPages; i++) s += (await (await pdf.getPage(i)).getTextContent()).items.map((x) => x.str ?? "").join(" ");
  await task.destroy();
  return s;
};
const tabOf = `window.__strataTabs.list.find((t) => t.path === ${JSON.stringify(file)})`;

// 1. Open the PDF from disk the way "Open with" does (the app starts on the library).
await evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "open-paths", payload: [${JSON.stringify(file)}] })`);
await sleep(1500);
const opened = await evaluate(`(() => { const t = ${tabOf}; return t && { kind: t.kind, pages: t.doc.pages.length }; })()`);
ok("opens the PDF as a pdf tab", opened?.kind === "pdf" && opened.pages === 2, opened);
await shot("pdf-open");

// 2. Draw with the pen.
const { cx, cy } = await evaluate(`(() => { const r = window.__strata.canvas.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 3 }; })()`);
const ev = (type, x, y, buttons) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1, pointerType: "pen", force: 0.5 });
await ev("mousePressed", cx - 100, cy, 1);
for (let i = 1; i <= 16; i++) (await ev("mouseMoved", cx - 100 + i * 12, cy + Math.sin(i / 2) * 15, 1), await sleep(8));
await ev("mouseReleased", cx + 92, cy, 0);
await sleep(200);
ok("pen draws on the PDF", (await evaluate(`${tabOf}.doc.strokes(0).length`)) === 1, {});

// 3. Save as a Strata PDF, close, reopen: the ink comes back as ink.
ok("saves", await evaluate(`window.__strataTabs.save(${tabOf})`), { error: await evaluate(`${tabOf}.error`) });
const saved = readFileSync(file);
ok("saved file is a PDF with the original text", saved.subarray(0, 5).toString() === "%PDF-" && (await text(saved)).includes("Secret 12345"), {});
await evaluate(`window.__strataTabs.close(${tabOf})`);
await sleep(300);
await evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "open-paths", payload: [${JSON.stringify(file)}] })`);
await sleep(1500);
const back = await evaluate(`(() => { const t = ${tabOf}; return t && { kind: t.kind, pages: t.doc.pages.length, strokes: t.doc.strokes(0).length, bg: t.doc.pages.get(0).get("bg")?.kind, notice: t.notice }; })()`);
ok("reopens with the stroke editable", back?.kind === "pdf" && back.pages === 2 && back.strokes === 1 && back.bg === "pdf" && !back.notice, back);
await shot("pdf-reopened");

// 4. Export all three PDF modes and an OpenRaster file through the native writers.
const out = {};
for (const [id, name] of [
  ["strata.pdf", "strata.pdf"],
  ["strata.universal", "universal.pdf"],
  ["strata.redact", "redact.pdf"],
  ["strata.ora", "page.ora"],
]) {
  const path = join(dir, name);
  const done = await evaluate(`(async () => {
    const { exporters } = await import("/src/lib/export/registry.ts");
    await import("/src/lib/export/builtins.ts");
    const e = exporters().find((x) => x.id === ${JSON.stringify(id)});
    const t = ${tabOf};
    return window.__strataTabs.exportTab(t, e, { ...(e.defaults ?? {}) }, [0], ${JSON.stringify(path)});
  })()`);
  ok(`exports ${id}`, done === true, { error: await evaluate(`${tabOf}.error`) });
  out[id] = readFileSync(path);
}
for (const id of ["strata.pdf", "strata.universal", "strata.redact"]) ok(`${id} is a PDF`, out[id].subarray(0, 5).toString() === "%PDF-", {});
ok("universal keeps the text", (await text(out["strata.universal"])).includes("Secret 12345"), {});
ok("redacted copy has no text", (await text(out["strata.redact"])).trim() === "", {});
const ora = out["strata.ora"];
ok("ora starts with a stored mimetype", ora.readUInt32LE(0) === 0x04034b50 && ora.readUInt16LE(8) === 0 && ora.subarray(30, 38).toString() === "mimetype" && ora.subarray(38, 54).toString() === "image/openraster", {});

await evaluate(`window.__strataTabs.close(${tabOf})`);
rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(results, null, 2));
process.exit(Object.values(results).every((v) => v === "ok") ? 0 : 1);
