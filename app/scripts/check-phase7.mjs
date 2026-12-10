// Phase 7 native sync check over CDP (pnpm tauri dev with remote debugging on 9222).
//   node scripts/check-phase7.mjs [http://127.0.0.1:9222] [screenshot-dir]
// Starts the in-memory WebDAV example server, points sync at it for a new "Phase7 Check" folder,
// then plays a second device: adds a stroke to the server's copy of an open note (it must appear
// live and stay out of Ctrl+Z), changes a PDF on both sides (a conflict copy must appear), and
// opens the revision browser. Refuses to run when sync is already set up; cleans up after itself.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const until = async (what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await what()) return true;
  return false;
};
const T = "window.__strataTabs";
const E = "window.__strata";
const L = "window.__strataLibrary";
const invoke = (cmd, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
const mod = (file) =>
  `(performance.getEntriesByType("resource").map((r) => r.name).find((n) => n.includes("/src/lib/doc/${file}")) ?? "/src/lib/doc/${file}")`;

const ADDR = "127.0.0.1:8097";
const DAV = `http://${ADDR}/dav/Strata/Phase7%20Check`;
const AUTH = { Authorization: `Basic ${Buffer.from("u:p").toString("base64")}` };

const before = await invoke("sync_config_get");
if (before.enabled || before.hasPassword) {
  console.log("Sync is already set up on this machine; not touching it. Turn it off (clear the server address) to run this check.");
  process.exit(2);
}

// A server left from an interrupted run would hold that run's files.
if (await fetch(`http://${ADDR}/dav/`, { method: "PROPFIND" }).catch(() => null)) {
  console.log(`Something is already serving ${ADDR}; stop it (e.g. a leftover dav_server) and retry.`);
  process.exit(2);
}
const server = spawn("cargo", ["run", "-q", "-p", "strata-sync", "--example", "dav_server", "--", ADDR], { cwd: join(import.meta.dirname, "../.."), shell: process.platform === "win32" });
const tmp = mkdtempSync(join(tmpdir(), "strata-p7-"));
let folder = null;
try {
  ok("server starts", await until(async () => (await fetch(`http://${ADDR}/dav/`, { method: "PROPFIND", headers: { ...AUTH, Depth: "0" } }).catch(() => null))?.status === 207, 120000), {});

  // 1. Sync on, for a new folder only. Tabs left by an interrupted run go first: a stale tab on
  // the same path would take the remote ink meant for the new one.
  await evaluate(`${T}.list.filter((t) => (t.path ?? "").includes("Phase7 Check")).forEach((t) => ${T}.close(t))`);
  await evaluate(`(${L}.folder = "", ${L}.refresh())`);
  folder = await evaluate(`${L}.mkdir("Phase7 Check")`);
  await invoke("sync_config_set", { config: { url: `http://${ADDR}/dav`, user: "u", base: "/Strata", device: "Check PC", enabled: true }, password: "p" });
  await invoke("sync_set_folder", { path: folder, on: true });

  // 2. A note in it, with one stroke, saved.
  // Ctrl+N, as a person would: makes the note and leaves the library; then file it in the folder.
  const key = (type) => send("Input.dispatchKeyEvent", { type, key: "n", code: "KeyN", windowsVirtualKeyCode: 78, modifiers: 2 });
  await key("keyDown");
  await key("keyUp");
  await sleep(800);
  await evaluate(`(window.__chk = ${T}.active.id, ${T}.active.folder = ${JSON.stringify(folder)})`);
  const TAB = `${T}.list.find((t) => t.id === window.__chk)`;
  await sleep(500);
  const { cx, cy } = await evaluate(`(() => { const r = ${E}.canvas.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 3 }; })()`);
  await evaluate(`${E}.set({ tool: "pen" })`);
  const ev = (type, x, y, buttons) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1, pointerType: "pen", force: 0.5 });
  await ev("mousePressed", cx - 80, cy, 1);
  for (let i = 1; i <= 12; i++) (await ev("mouseMoved", cx - 80 + i * 12, cy + Math.sin(i / 2) * 12, 1), await sleep(8));
  await ev("mouseReleased", cx + 64, cy, 0);
  await sleep(200);
  ok("saves", await evaluate(`${T}.save(${TAB})`), {});
  const path = await evaluate(`${TAB}.path`);
  const name = path.split(/[\\/]/).pop();
  await invoke("sync_now");
  const remote = `${DAV}/${encodeURIComponent(name)}`;
  ok("uploads the note", await until(async () => (await fetch(remote, { headers: AUTH })).status === 200), { remote });

  // 3. Another device adds a stroke to the server's copy.
  const local = await evaluate(`${TAB}.doc.strokes(0).get(0).get("id")`);
  const b64 = await evaluate(`(async () => { try {
    const io = await import(${mod("io.ts")}); const { NoteDoc, fromY } = await import(${mod("note.ts")});
    const f = await io.readNote(${JSON.stringify(path)});
    const d = NoteDoc.load(f.doc);
    d.addStrokes(0, [fromY(d.strokes(0).get(0))]); // a second stroke (addStrokes gives it its own id)
    const out = ${JSON.stringify(join(tmp, "remote.strata"))};
    await io.writeNote(out, { manifest: { ...f.manifest, modified: Date.now() }, doc: d.encode(), files: f.files });
    const b = await io.readBytes(out); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); } catch (e) { return "ERR " + String(e?.stack ?? e); }
  })()`);
  if (b64.startsWith("ERR ")) throw new Error(b64 + " " + JSON.stringify({ path, folder, files: readdirSync(folder) }));
  const put = await fetch(remote, { method: "PUT", headers: AUTH, body: Buffer.from(b64, "base64") });
  ok("second device uploads", put.status < 300, put.status);
  await invoke("sync_now");
  const ids = () => evaluate(`${TAB}.doc.strokes(0).toArray().map((s) => s.get("id")).sort().join(",")`);
  ok("remote ink appears live in the open note", await until(async () => (await ids()).split(",").length === 2), await ids());
  await shot("remote-ink");
  await evaluate(`${TAB}.doc.undo.undo()`);
  const left = await ids();
  ok("Ctrl+Z undoes only local ink", left.split(",").length === 1 && left !== local, { left, local });
  await evaluate(`${TAB}.doc.undo.redo()`);

  // 4. A PDF changed on both sides becomes a conflict copy.
  const pdf = join(folder, "check.pdf");
  const bytes = (s) => `[${[...Buffer.from(`%PDF-1.4\n% ${s}\n%%EOF\n`)].join(",")}]`;
  await evaluate(`(async () => (await import(${mod("io.ts")})).writeBytes(${JSON.stringify(pdf)}, new Uint8Array(${bytes("base")})))()`);
  await invoke("sync_now");
  ok("uploads the PDF", await until(async () => (await fetch(`${DAV}/check.pdf`, { headers: AUTH })).status === 200), {});
  await fetch(`${DAV}/check.pdf`, { method: "PUT", headers: AUTH, body: `%PDF-1.4\n% tablet\n%%EOF\n` });
  await evaluate(`(async () => (await import(${mod("io.ts")})).writeBytes(${JSON.stringify(pdf)}, new Uint8Array(${bytes("pc")})))()`);
  await invoke("sync_now");
  const conflict = async () => readdirSync(folder).some((f) => f.startsWith("check (conflict Check PC "));
  ok("PDF edited on both sides makes a conflict copy", await until(conflict), readdirSync(folder));

  // 5. The revision browser shows the save and the merge.
  await evaluate(`${T}.save(${TAB})`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "h", code: "KeyH", windowsVirtualKeyCode: 72, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "h", code: "KeyH", windowsVirtualKeyCode: 72, modifiers: 2 });
  await sleep(500);
  const ticks = await evaluate(`document.querySelectorAll('[aria-label="Revision history"] .ticks span').length`);
  ok("revision browser lists the revisions", ticks >= 3, { ticks });
  await shot("revisions");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
} finally {
  await evaluate(`${T}.list.filter((t) => t.id === window.__chk).forEach((t) => ${T}.close(t))`).catch(() => {});
  if (folder) await invoke("sync_set_folder", { path: folder, on: false }).catch(() => {});
  await invoke("sync_config_set", { config: { ...before, url: "", base: before.base || "/Strata", device: "", enabled: false }, password: null }).catch(() => {});
  if (folder) rmSync(folder, { recursive: true, force: true });
  await evaluate(`${L}.refresh()`).catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
  server.kill();
  if (process.platform === "win32") spawnSync("taskkill", ["/F", "/IM", "dav_server.exe"]);
}
console.log(results);
process.exit(Object.values(results).every((r) => r === "ok") ? 0 : 1);
