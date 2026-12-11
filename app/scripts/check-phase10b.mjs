// Phase 10b native checks: dark theme, flipped pages, export colours, import, same-name safety.
//
//   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 pnpm tauri dev
//   node scripts/check-phase10b.mjs [http://127.0.0.1:9222]
//
// Checks: (a) the pre-paint script sets data-theme="dark" before <body> exists; (b) black ink on
// "None" paper draws light in dark theme and a highlighter over it stays yellow with the ink still
// readable; (c) the PDF export keeps the ink dark; (d) a generated .xopp opens with its strokes;
// (e) with "replace" on, a note open in another tab is never the one replaced. Restores the theme
// pref, closes the tabs it opened and deletes its temp folder.
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const cdp = process.argv[2] ?? "http://127.0.0.1:9222";
const results = {};
const ok = (name, pass, detail) => (results[name] = pass ? "ok" : `FAIL ${JSON.stringify(detail)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await what()) return true;
  return false;
};
/** HSL lightness and hue of an [r, g, b] 0..255 pixel. */
function hsl([r, g, b]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, l };
  const d = max - min;
  const h = max === R ? ((G - B) / d + (G < B ? 6 : 0)) * 60 : max === G ? ((B - R) / d + 2) * 60 : ((R - G) / d + 4) * 60;
  return { h, l };
}
async function line(page, x0, y0, x1, y1) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 20, y0 + ((y1 - y0) * i) / 20);
  await page.mouse.up();
}

const dir = mkdtempSync(join(tmpdir(), "strata-p10b-"));
const app = await chromium.connectOverCDP(cdp);
const page = app.contexts()[0].pages().find((p) => !p.url().startsWith("devtools")) ?? app.contexts()[0].pages()[0];
let savedTheme;
const opened = [];
try {
  await until(() => page.evaluate(() => !!window.__strataTabs), 20000);
  savedTheme = await page.evaluate(() => JSON.parse(localStorage.getItem("strata.library") || "{}").theme ?? null);

  // (a) Theme before first paint.
  await page.evaluate(() => {
    const p = JSON.parse(localStorage.getItem("strata.library") || "{}");
    localStorage.setItem("strata.library", JSON.stringify({ ...p, theme: "dark", welcomed: true }));
  });
  await page.addInitScript(() => {
    new MutationObserver((_, o) => {
      if (!document.body) return;
      window.__p10bTheme = document.documentElement.dataset.theme ?? "none";
      o.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await until(() => page.evaluate(() => !!window.__strataTabs), 20000);
  const first = await page.evaluate(() => window.__p10bTheme);
  ok("dark before first paint", first === "dark", first);

  // (b) Flipped ink and highlighter, read back from the GPU.
  await page.evaluate(() => {
    const t = window.__strataTabs.newNote(null, "pages");
    window.__strataLibrary.setPref("darkPages", true);
    return t.id;
  }).then((id) => opened.push(id));
  await sleep(800);
  await page.getByRole("button", { name: "Fineliner" }).click();
  await page.getByRole("button", { name: "Graphite" }).click();
  await line(page, 300, 320, 600, 320);
  await page.getByRole("button", { name: "Highlighter", exact: true }).click();
  await page.getByRole("button", { name: "Highlighter yellow" }).click();
  await line(page, 450, 250, 450, 400);
  await sleep(500);
  const px = await page.evaluate((pts) => {
    window.__strata.render();
    const c = document.querySelector("canvas");
    const gl = c.getContext("webgl2");
    const r = c.getBoundingClientRect();
    const s = c.width / r.width;
    return pts.map(([x, y]) => {
      const out = new Uint8Array(4);
      gl.readPixels(Math.round((x - r.left) * s), Math.round(c.height - (y - r.top) * s), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return [...out.slice(0, 3)];
    });
  }, [[360, 320], [450, 370], [450, 320]]);
  const [ink, hi, both] = px.map(hsl);
  ok("ink draws light on a dark page", ink.l > 0.8, px[0]);
  ok("highlighter stays yellow", hi.h > 40 && hi.h < 70, px[1]);
  ok("ink under highlighter still readable", both.l > 0.6, px[2]);

  // (c) Export keeps the real (dark) ink.
  const dark = await page.evaluate(async () => {
    const { buildPdf } = await import("/src/lib/export/pdf.ts");
    const t = window.__strataTabs.active;
    const bytes = await buildPdf(t.doc, t.files ?? new Map(), "strata", { title: "check" });
    const text = new TextDecoder("latin1").decode(bytes);
    const streams = [];
    for (const m of text.matchAll(/(?<!end)stream\r?\n/g)) {
      const start = m.index + m[0].length;
      let end = text.indexOf("endstream", start);
      while (end > start && (text[end - 1] === "\n" || text[end - 1] === "\r")) end--;
      const raw = bytes.slice(start, end);
      try {
        const s = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate"));
        streams.push(new TextDecoder("latin1").decode(await new Response(s).arrayBuffer()));
      } catch {
        streams.push(new TextDecoder("latin1").decode(raw));
      }
    }
    const ops = streams.join("\n").match(/[\d.]+ [\d.]+ [\d.]+ (rg|RG)/g) ?? [];
    return ops.some((o) => o.split(" ").slice(0, 3).every((v) => Number(v) < 0.3));
  });
  ok("PDF keeps ink dark", dark, "no dark colour operator");

  // (d) Xournal++ import through the open-paths route.
  const xopp = join(dir, "From Xournal.xopp");
  writeFileSync(
    xopp,
    gzipSync(
      `<?xml version="1.0"?><xournal creator="check" fileversion="4"><page width="595.27" height="841.89"><background type="solid" color="#ffffffff" style="lined"/><layer><stroke tool="pen" color="#000000ff" width="1.4">10 10 80 80</stroke><stroke tool="highlighter" color="#ffff00a0" width="8">10 80 200 80</stroke></layer></page></xournal>`,
    ),
  );
  await page.evaluate((p) => window.__strataTabs.openPaths([p]), xopp);
  const imported = await until(() => page.evaluate(() => window.__strataTabs.active?.doc.strokes(0).length === 2), 8000);
  opened.push(await page.evaluate(() => window.__strataTabs.active?.id));
  ok("xopp imports its strokes", imported, await page.evaluate(() => window.__strataTabs.active?.doc.strokes(0).length));

  // (e) "Replace" never bins a note open in another tab.
  const keep = join(dir, "Same.strata");
  writeFileSync(keep, "placeholder");
  const safe = await page.evaluate((path) => {
    const tabs = window.__strataTabs;
    const a = tabs.newNote();
    a.path = path;
    a.title = "Same";
    const b = tabs.newNote();
    b.title = "Same";
    tabs.sameName = "replace";
    const may = tabs.mayReplace(b);
    tabs.sameName = window.__strataLibrary.prefs.sameName;
    return { may, ids: [a.id, b.id] };
  }, keep);
  opened.push(...safe.ids);
  ok("open note is never replaced", !safe.may && existsSync(keep), safe);
} finally {
  await page
    .evaluate(
      ({ ids, theme }) => {
        const tabs = window.__strataTabs;
        for (const t of tabs.list.filter((t) => ids.includes(t.id))) ((t.dirty = false), void tabs.close(t));
        const p = JSON.parse(localStorage.getItem("strata.library") || "{}");
        if (theme === null) delete p.theme;
        else p.theme = theme;
        localStorage.setItem("strata.library", JSON.stringify(p));
      },
      { ids: opened, theme: savedTheme ?? null },
    )
    .catch(() => {});
  rmSync(dir, { recursive: true, force: true });
  await app.close();
}
for (const [k, v] of Object.entries(results)) console.log(`${v === "ok" ? "OK  " : "FAIL"} ${k}${v === "ok" ? "" : " " + v}`);
process.exit(Object.values(results).every((v) => v === "ok") ? 0 : 1);
