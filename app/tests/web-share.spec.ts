import { expect, test, type Page } from "@playwright/test";

// Sharing from the web app (docs/WEB-APP.md, phase 2). The whole path needs a signaling server:
//   PORT=8788 node ../server/node/main.ts     then     STRATA_SIGNAL=ws://localhost:8788/ws pnpm test:e2e web-share
const SIGNAL = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env.STRATA_SIGNAL;

const strokes = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strata: { page: { strokes: unknown[] } } }).__strata.page.strokes.length);

async function start(page: Page, signaling: string) {
  await page.addInitScript((s) => localStorage.setItem("strata.collab", JSON.stringify({ signaling: s })), signaling);
  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  await page.waitForFunction(() => "__strata" in window);
}

async function draw(page: Page, y: number) {
  await page.mouse.move(400, y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) await page.mouse.move(400 + i * 10, y + i);
  await page.mouse.up();
}

test("the web app makes a share link, and Sharing can be turned off", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await start(page, "ws://localhost:9/ws"); // nobody there: the link is still made
  await draw(page, 300);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByLabel("Invite code")).toHaveText(/^[A-Z2-9]{4} [A-Z2-9]{4}$/, { timeout: 15_000 });
  await page.getByRole("button", { name: "Done" }).click();

  await page.keyboard.press("Control+,");
  await page.getByRole("tab", { name: "Sync" }).click();
  await expect(page.getByLabel("Live editing between my devices")).toBeChecked(); // this build has OneDrive (playwright.config.ts)
  expect(errors).toEqual([]);
});

test("one web app hosts a note and another joins it by code", async ({ browser }) => {
  test.skip(!SIGNAL, "needs STRATA_SIGNAL");
  const host = await (await browser.newContext()).newPage();
  const guest = await (await browser.newContext()).newPage();
  await Promise.all([start(host, SIGNAL!), start(guest, SIGNAL!)]);
  await draw(host, 300);
  await host.getByRole("button", { name: "Share", exact: true }).click();
  await host.getByRole("button", { name: "Copy link" }).click();
  const code = (await host.getByLabel("Invite code").textContent())!;
  await host.getByRole("button", { name: "Done" }).click();

  await guest.getByRole("button", { name: "Library" }).click();
  await guest.getByRole("button", { name: /other|more|arrow|kind/i }).first().click();
  await guest.getByText("Join a shared note…").click();
  await guest.getByLabel("Code or link").fill(code);
  await guest.getByRole("button", { name: "Join", exact: true }).click();
  await expect.poll(() => strokes(guest), { timeout: 20_000 }).toBe(1);

  // Both ways.
  await draw(guest, 400);
  await expect.poll(() => strokes(host), { timeout: 10_000 }).toBe(2);
  await draw(host, 500);
  await expect.poll(() => strokes(guest), { timeout: 10_000 }).toBe(3);
});
