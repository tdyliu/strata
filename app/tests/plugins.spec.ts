import { expect, test, type Page } from "@playwright/test";
// @ts-expect-error Node built-in; tests only
import { readFileSync } from "node:fs";
// @ts-expect-error Node built-in; tests only
import { createServer } from "node:http";
import { writeZip } from "../src/lib/web/zip";

// Plugins (docs/PLUGINS.md) in the real page: the frame, the worker and the content policy only exist here.
type Engine = { page: { strokes: { points: number[] }[]; items: { text?: string }[] }; undo(): void };
const ink = (page: Page) =>
  page.evaluate(() => {
    const p = (window as unknown as { __strata: Engine }).__strata.page;
    return { strokes: p.strokes.length, items: p.items.length };
  });
const buffer = (b: Uint8Array) => (globalThis as unknown as { Buffer: { from(b: Uint8Array): never } }).Buffer.from(b);

async function openSettings(page: Page) {
  await page.keyboard.press("Control+,");
  await page.getByRole("tab", { name: "Plugins" }).click();
}

async function start(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  await page.waitForFunction(() => "__strata" in window);
}

/** Installs a one-command plugin from a file and runs it from the Insert menu. */
async function installAndRun(page: Page, code: string, permissions = ["read", "edit"]) {
  const manifest = { apiVersion: 1, id: "probe", name: "Probe", version: "1.0.0", permissions, commands: [{ id: "go", label: "Run probe" }] };
  const bytes = await writeZip([
    ["plugin.json", new TextEncoder().encode(JSON.stringify(manifest)), false],
    ["main.js", new TextEncoder().encode(code), false],
  ]);
  await openSettings(page);
  await page.locator('input[type="file"][aria-label^="Plugin file"]').setInputFiles({ name: "probe.strata-plugin", mimeType: "application/zip", buffer: buffer(bytes) });
  await page.getByRole("button", { name: /^(Add plugin|Replace)$/ }).click();
  await expect(page.getByRole("button", { name: /^(Add plugin|Replace)$/ })).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Use Probe" })).toBeChecked();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: /Run probe/ }).click();
}

test("an example installs, its command draws in one undo step, and it survives a reload", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await start(page);
  await openSettings(page);
  await page.getByRole("region", { name: "Graph tools" }).getByRole("button", { name: "Add…" }).click();
  await expect(page.getByText("It can't use the internet, your files or other notes.")).toBeVisible();
  await page.getByRole("button", { name: "Add plugin" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();

  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: /Draw x and y axes/ }).click();
  await expect.poll(() => ink(page)).toEqual({ strokes: 22, items: 20 });
  await expect(page.locator("iframe")).toHaveCount(0); // thrown away after the call
  await page.keyboard.press("Control+z");
  await expect.poll(() => ink(page)).toEqual({ strokes: 0, items: 0 });

  await page.reload();
  await page.waitForFunction(() => "__strata" in window);
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /Smooth ink/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a plugin can't reach the network, storage or the page", async ({ page }) => {
  // Listens at the far end: the browser also announces requests its policy then refuses to send.
  const outside: string[] = [];
  const server = createServer((q: { url: string }, r: { setHeader(k: string, v: string): void; end(s: string): void }) => {
    outside.push(q.url);
    r.setHeader("Access-Control-Allow-Origin", "*");
    r.end("");
  });
  server.on("upgrade", (q: { url: string }, s: { destroy(): void }) => (outside.push(q.url), s.destroy()));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const origin = `http://127.0.0.1:${server.address().port}`;
  // The listener works: the page itself can reach it.
  await start(page);
  await page.evaluate((o) => fetch(o + "/control"), origin);
  await installAndRun(
    page,
    `const origin = ${JSON.stringify(origin)};
     const tries = {
       fetch: () => fetch(origin + "/escape-fetch"),
       cors: () => fetch(origin + "/escape-cors", { mode: "no-cors" }),
       xhr: () => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open("GET", origin + "/escape-xhr"); x.onload = ok; x.onerror = () => no(1); x.send(); }),
       socket: () => new Promise((ok, no) => { const s = new WebSocket(origin.replace("http", "ws") + "/escape-ws"); s.onopen = ok; s.onerror = () => no(1); }),
       script: async () => importScripts(origin + "/escape-script.js"),
       module: () => import(origin + "/escape-module.js"),
       nested: () => new Promise((ok, no) => { const w = new Worker(URL.createObjectURL(new Blob(["fetch('" + origin + "/escape-nested').then(() => postMessage(1), () => postMessage(0))"]))); w.onmessage = (e) => (e.data ? ok() : no(1)); w.onerror = () => no(1); }),
       db: () => new Promise((ok, no) => { const r = indexedDB.open("strata-plugins"); r.onsuccess = ok; r.onerror = () => no(1); }),
       opfs: () => navigator.storage.getDirectory(),
       caches: () => caches.keys(),
       page: async () => { if (typeof document === "undefined" && typeof window === "undefined" && typeof parent === "undefined") throw 1; },
       tauri: async () => { if (!("__TAURI_INTERNALS__" in self)) throw 1; },
     };
     strata.command("go", async () => {
       const got = [];
       for (const [name, f] of Object.entries(tries)) {
         try { await f(); got.push(name); } catch {}
       }
       return { message: "Reached: " + (got.join(", ") || "nothing") };
     });`,
  );
  await expect(page.locator(".plugin-notice")).toHaveText("Reached: nothing", { timeout: 15_000 });
  await page.waitForTimeout(500); // anything still on its way
  expect(outside).toEqual(["/control"]);
  server.close();
});

test("a stuck, broken or overreaching plugin leaves the note alone and Strata working", async ({ page }) => {
  await start(page);
  // Never answers: the page stays responsive meanwhile.
  await installAndRun(page, `strata.command("go", () => { for (;;); });`);
  await page.mouse.move(400, 300);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(400 + i * 10, 300);
  await page.mouse.up();
  await expect.poll(() => ink(page)).toEqual({ strokes: 1, items: 0 });

  await page.reload();
  await page.waitForFunction(() => "__strata" in window);
  await installAndRun(page, `strata.command("go", () => {`);
  await expect(page.locator(".plugin-notice")).toContainText("Run probe didn't work. Probe: ");

  await page.reload();
  await page.waitForFunction(() => "__strata" in window);
  await installAndRun(page, `strata.command("go", ({ pages }) => ({ strokes: [{ points: [[1, 1], [2, 2]] }], message: "ink: " + pages[0].strokes.length }));`, ["read"]);
  await expect(page.locator(".plugin-notice")).toContainText("no permission");
});

async function addExample(page: Page, name: string) {
  await openSettings(page);
  await page.getByRole("region", { name }).getByRole("button", { name: "Add…" }).click();
  await page.getByRole("button", { name: "Add plugin" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
}

test("a tool's panel stays open and runs on each stroke drawn", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await start(page);
  await addExample(page, "Arrows");
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: /Arrow pen/ }).click();
  const panel = page.getByRole("region", { name: "Arrow pen" });
  const drawLine = async (y: number) => {
    await page.mouse.move(600, y);
    await page.mouse.down();
    for (let i = 1; i <= 15; i++) await page.mouse.move(600 + i * 12, y);
    await page.mouse.up();
  };
  await drawLine(300);
  await expect.poll(() => ink(page)).toEqual({ strokes: 2, items: 0 });
  await panel.getByLabel("Heads at both ends").check();
  // Two in a row: each waits its turn.
  await drawLine(380);
  await drawLine(460);
  await expect.poll(() => ink(page)).toEqual({ strokes: 8, items: 0 });
  await page.screenshot({ path: info.outputPath("panel.png") });
  await page.keyboard.press("Control+z"); // takes back the heads, not the line
  await expect.poll(() => ink(page)).toEqual({ strokes: 6, items: 0 });
  await panel.getByLabel("Use on each stroke I draw").uncheck();
  await drawLine(540);
  await page.waitForTimeout(500);
  expect(await ink(page)).toEqual({ strokes: 7, items: 0 });
  await panel.getByRole("button", { name: "Close Arrow pen" }).click();
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a plugin sees and lines up pictures", async ({ page }) => {
  await start(page);
  await addExample(page, "Picture tools");
  const png = await page.evaluate(async () => {
    const c = new OffscreenCanvas(60, 30);
    c.getContext("2d")!.fillRect(0, 0, 60, 30);
    return [...new Uint8Array(await (await c.convertToBlob()).arrayBuffer())];
  });
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  const file = (name: string) => ({ name, mimeType: "image/png", buffer: buffer(new Uint8Array(png)) });
  await page.locator('input[type="file"][accept="image/*"]').setInputFiles([file("a.png"), file("b.png")]);
  await expect.poll(async () => (await ink(page)).items).toBe(2);
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: /Line up pictures/ }).click();
  await page.getByRole("region", { name: "Line up pictures" }).getByRole("button", { name: "Run" }).click();
  await expect(page.locator(".plugin-notice")).toHaveText("Lined up 2 pictures.");
  const at = await page.evaluate(() => (window as unknown as { __strata: { page: { items: { x: number; y: number; w: number; h: number }[] } } }).__strata.page.items.map((i) => [i.x, i.y, i.w, i.h]));
  expect(at[0][1]).toBe(at[1][1]);
  expect(at[1][0] - at[0][0]).toBeCloseTo(at[0][2] + 16);
  expect(at[0][2] / at[0][3]).toBeCloseTo(2);
});

test("the text plugin opens a .md file and exports Markdown", async ({ page }) => {
  await start(page);
  await openSettings(page);
  await page.getByRole("region", { name: "Text files" }).getByRole("button", { name: "Add…" }).click();
  await page.getByRole("button", { name: "Add plugin" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();

  const chooser = page.waitForEvent("filechooser");
  void page.evaluate(() => (window as unknown as { __strataTabs: { openWithDialog(): Promise<boolean> } }).__strataTabs.openWithDialog());
  await (await chooser).setFiles({ name: "Biology.md", mimeType: "text/markdown", buffer: buffer(new TextEncoder().encode("Cells\r\n\r\nThe nucleus holds DNA.\n")) });
  await expect(page.getByRole("tab", { name: /^Biology/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __strata: Engine }).__strata.page.items[0]?.text)).toBe("Cells\n\nThe nucleus holds DNA.");

  await page.keyboard.press("Control+e");
  await page.getByText("Markdown (typed text)").click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export…" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Biology.md");
  expect(readFileSync(await file.path(), "utf8")).toBe("# Biology\n\n## Page 1\n\nCells\n\nThe nucleus holds DNA.\n");
});
