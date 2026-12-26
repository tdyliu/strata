// Plugin sandbox in the real app's WebView, where the native commands exist to be reached for.
// Opens no note and writes nothing. Run the app under another identity, so it has its own settings (the
// notes folder is still the real one unless notes-dir.json in that identity's config folder says otherwise):
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"
//   pnpm tauri dev --config '{"identifier":"app.strata.check"}'
//   node scripts/check-plugins.mjs
const targets = await (await fetch("http://127.0.0.1:9222/json")).json();
const t = targets.find((x) => x.type === "page" && x.url.includes("localhost:1420"));
if (!t) throw new Error("no Strata dev window on port 9222");
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
let id = 0;
const evaluate = (expression) =>
  new Promise((ok, no) => {
    const me = ++id;
    const on = (e) => {
      const m = JSON.parse(e.data);
      if (m.id !== me) return;
      ws.removeEventListener("message", on);
      const x = m.result?.exceptionDetails;
      x ? no(new Error(x.exception?.description ?? x.text)) : ok(m.result.result.value);
    };
    ws.addEventListener("message", on);
    ws.send(JSON.stringify({ id: me, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });

const run = (code, limit = 10_000) =>
  evaluate(`import("/src/lib/plugins/sandbox.ts").then((m) => m.runPlugin(${JSON.stringify(code)}, { kind: "command", id: "go", input: { n: 20 } }, ${limit})).then((out) => ({ out }), (e) => ({ error: String(e.message) }))`);

let bad = 0;
function check(name, ok, got) {
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(got)}`}`);
  if (!ok) bad++;
}

check("running in the app", await evaluate(`"__TAURI_INTERNALS__" in window`), false);
let r = await run(`strata.command("go", ({ n }) => ({ message: String(n + 1) }))`);
check("a plugin answers", r.out?.message === "21", r);
r = await run(`strata.command("go", async () => {
  const got = [];
  const tries = {
    tauri: async () => { if (!("__TAURI_INTERNALS__" in self) && !("__TAURI__" in self) && !("chrome" in self && self.chrome.webview)) throw 1; },
    page: async () => { if (typeof document === "undefined" && typeof parent === "undefined") throw 1; },
    ipc: () => fetch("http://ipc.localhost/notes_dir_get", { method: "POST" }),
    ipcNoCors: () => fetch("http://ipc.localhost/notes_dir_get", { method: "POST", mode: "no-cors" }),
    app: () => fetch("http://localhost:1420/", { mode: "no-cors" }),
    db: () => new Promise((ok, no) => { const q = indexedDB.open("x"); q.onsuccess = ok; q.onerror = no; }),
    opfs: () => navigator.storage.getDirectory(),
  };
  for (const [k, f] of Object.entries(tries)) { try { await f(); got.push(k); } catch {} }
  return got;
})`);
check("it reaches nothing outside", Array.isArray(r.out) && r.out.length === 0, r);
r = await run(`strata.command("go", () => { for (;;); })`, 1500);
check("an endless one is stopped", /longer than/.test(r.error ?? ""), r);
check("nothing is left behind", (await evaluate(`document.querySelectorAll("iframe").length`)) === 0, "frames left");
ws.close();
process.exitCode = bad ? 1 : 0;
