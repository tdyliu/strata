// Page-level CDP helpers for the perf scripts (WebView2 or Android WebView).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Connects to the first page target, waits for Strata's engine, and returns send/evaluate plus note helpers. */
export async function connect(endpoint = "http://127.0.0.1:9222") {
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
  for (let i = 0; !(await evaluate(`"__strata" in window`)); i++) {
    if (i > 100) throw new Error("Strata engine not found on page");
    await sleep(100);
  }
  /** Tabs opened here: closed and moved to Strata's bin by `cleanup`, so the notes folder stays clean. */
  const created = [];
  const newNote = async () => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "n", code: "KeyN", modifiers: 2, windowsVirtualKeyCode: 78 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "n", code: "KeyN", modifiers: 2, windowsVirtualKeyCode: 78 });
    await sleep(400);
    created.push(await evaluate(`window.__strataTabs.active?.id`));
  };
  const cleanup = async () => {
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
  };
  return { send, evaluate, newNote, cleanup, sleep };
}
