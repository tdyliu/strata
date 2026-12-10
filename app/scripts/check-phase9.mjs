// Phase 9 live collaboration, native host to browser guest over LAN signaling.
//
//   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 pnpm tauri dev
//   node scripts/check-phase9.mjs [http://127.0.0.1:9222]
//
// The app (host) opens a note saved to a temp folder and shares an edit link without "others"; a headless
// Chromium opens it from the dev server. Checks: the guest joins over LAN signaling, ink travels both ways,
// and the guest can't erase the host's stroke. Closes the note and deletes the temp folder afterwards.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const cdp = process.argv[2] ?? "http://127.0.0.1:9222";
const results = {};
const ok = (name, pass, detail) => (results[name] = pass ? "ok" : `FAIL ${JSON.stringify(detail)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await what()) return true;
  return false;
};
async function scribble(page, x, y) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) await page.mouse.move(x + i * 10, y + Math.sin(i / 2) * 25);
  await page.mouse.up();
}
const strokes = (page) => page.evaluate(() => window.__strataTabs.active.doc.strokes(0).map((m) => m.get("id")));

const dir = mkdtempSync(join(tmpdir(), "strata-p9-"));
const app = await chromium.connectOverCDP(cdp);
const host = app.contexts()[0].pages().find((p) => !p.url().startsWith("devtools")) ?? app.contexts()[0].pages()[0];
const browser = await chromium.launch();
let guest;
try {
  ok("collaboration loaded", await until(() => host.evaluate(() => !!window.__strataCollab), 15000), "no __strataCollab");
  const link = await host.evaluate(async (path) => {
    const t = window.__strataTabs.newNote();
    t.path = path; // shared notes are saved: keep this one out of the notes folder
    const out = await window.__strataCollab.share(t, { role: "edit", perms: ["ink", "text", "images", "pages"], expires: null, save: false });
    return out.link;
  }, join(dir, "p9.strata"));
  const token = link.split("#")[1];
  const inv = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());
  ok("link carries LAN signaling", /^ws:\/\/\d+\.\d+\.\d+\.\d+:\d+\/ws$/.test(inv.lan ?? ""), inv.lan);

  guest = await browser.newPage();
  await guest.goto(`http://localhost:1420/join#${token}`);
  await guest.getByLabel("Your name").fill("Check");
  await guest.getByRole("button", { name: "Continue in browser" }).click();
  const joined = await until(async () => /Editing a shared note/.test((await guest.locator(".guest").textContent()) ?? ""), 30000);
  ok("guest joins", joined, await guest.locator(".guest").textContent());

  // CDP mouse input doesn't reach the native WebView's canvas, so the host's ink is a copy made through the
  // document (still authored by the host) of the guest's stroke.
  await scribble(guest, 300, 450);
  const [guestStroke] = await strokes(guest);
  ok("guest ink reaches host", await until(async () => (await strokes(host)).includes(guestStroke), 10000), await strokes(host));
  const hostStroke = await host.evaluate((id) => window.__strataTabs.active.doc.duplicateStrokes(0, [id], 0, -60)[0], guestStroke);
  ok("host ink reaches guest", await until(async () => (await strokes(guest)).includes(hostStroke), 10000), await strokes(guest));

  // Without "others", erasing the host's stroke is refused everywhere (the guest's own stroke may go).
  await guest.evaluate(() => window.__strata.set({ tool: "eraser" }));
  for (let y = 200; y <= 520; y += 15) {
    await guest.mouse.move(250, y);
    await guest.mouse.down();
    await guest.mouse.move(500, y, { steps: 10 });
    await guest.mouse.up();
  }
  await sleep(2000);
  ok("host keeps its stroke", (await strokes(host)).includes(hostStroke), await strokes(host));
  ok("guest is told", /only change your own work/.test((await guest.locator(".guest").textContent()) ?? ""), await guest.locator(".guest").textContent());
  ok("guest shows it again", await until(async () => (await strokes(guest)).includes(hostStroke), 10000), await strokes(guest));
  if (Object.values(results).some((r) => r !== "ok")) {
    console.log("host", await host.evaluate(() => {
      const t = window.__strataTabs.active, s = window.__strataCollab.sessions.get(t.id);
      return { strokes: t.doc.strokes(0).length, pages: t.doc.pages.length, engineDoc: window.__strata.doc === t.doc, hostDoc: s?.h?.doc === t.doc, peers: s?.peers().map((p) => [p.name, p.access.role]) };
    }));
    console.log("guest", await guest.evaluate(() => {
      const t = window.__strataTabs.active;
      return { strokes: t.doc.strokes(0).length, pages: t.doc.pages.length, engineDoc: window.__strata.doc === t.doc };
    }));
  }
} finally {
  await host.evaluate(async () => {
    const t = window.__strataTabs.active;
    if (t) {
      t.dirty = false;
      await window.__strataTabs.close(t);
    }
  }).catch(() => {});
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(results);
process.exit(Object.values(results).every((r) => r === "ok") ? 0 : 1);
