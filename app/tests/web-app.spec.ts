import { expect, test, type Page } from "@playwright/test";
// @ts-expect-error Node built-in; tests only
import { readFileSync } from "node:fs";
import { writeStrata } from "../src/lib/web/strata";

// The web app (docs/WEB-APP.md): notes saved in the browser's private storage survive a reload.
const strokes = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strata: { page: { strokes: unknown[] } } }).__strata.page.strokes.length);

async function draw(page: Page, y: number) {
  await page.mouse.move(400, y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(400 + i * 10, y + Math.sin(i / 3) * 30);
  await page.mouse.up();
}

test("a note autosaves in the browser, is listed in the library, and reopens after a reload", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  await draw(page, 300);
  await draw(page, 400);
  await expect(page.getByRole("button", { name: /^Saved/ })).toBeVisible({ timeout: 15_000 });

  await page.reload();
  await expect(page.getByTestId("canvas")).toBeVisible();
  await expect.poll(() => strokes(page), { timeout: 10_000 }).toBe(2);

  await page.getByRole("button", { name: "Library" }).click();
  await expect(page.getByText("Untitled", { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a save waits for the pen to lift", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  await draw(page, 300);
  await page.mouse.move(400, 400);
  await page.mouse.down();
  await page.mouse.move(450, 410);
  await page.evaluate(() => {
    const w = window as unknown as { __strataTabs: { active: unknown; save(t: unknown): Promise<unknown> }; __saved?: boolean };
    void w.__strataTabs.save(w.__strataTabs.active).then(() => (w.__saved = true));
  });
  const saved = () => page.evaluate(() => !!(window as unknown as { __saved?: boolean }).__saved);
  await page.waitForTimeout(1500);
  expect(await saved()).toBe(false);
  await page.mouse.up();
  await expect.poll(saved, { timeout: 3000 }).toBe(true);
});

test("a .strata file from another device imports into the web library", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  void page.evaluate(() => (window as unknown as { __strataTabs: { openWithDialog(): Promise<boolean> } }).__strataTabs.openWithDialog());
  // A real note (the sync tests' Yjs document) in the same container the native apps write.
  const doc = readFileSync("../crates/strata-sync/tests/fixtures/base.yjs");
  const bytes = await writeStrata({
    manifest: { formatVersion: 5, appVersion: "0.11.0", title: "From the PC", pages: [], thumbnails: {}, modified: 1, docId: "d1", revisions: [] },
    doc: new Uint8Array(doc),
    files: new Map(),
  });
  await (await chooser).setFiles({ name: "From the PC.strata", mimeType: "application/octet-stream", buffer: (globalThis as unknown as { Buffer: { from(b: Uint8Array): never } }).Buffer.from(bytes) });
  await expect(page.getByRole("tab", { name: /From the PC/ })).toBeVisible();
  await page.getByRole("button", { name: "Library" }).click();
  await expect(page.getByText("From the PC", { exact: true }).first()).toBeVisible();
});

test("the floating eraser button: tap switches, hold erases until let go, drag moves it", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("strata.library", JSON.stringify({ eraserButton: "show" })));
  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  const btn = page.locator(".floating-eraser");
  await expect(btn).toHaveAttribute("aria-pressed", "false");

  await btn.click();
  await expect(btn).toHaveAttribute("aria-pressed", "true");
  await btn.click();
  await expect(btn).toHaveAttribute("aria-pressed", "false");

  const box = (await btn.boundingBox())!;
  await page.mouse.move(box.x + 28, box.y + 28);
  await page.mouse.down();
  await expect(btn).toHaveAttribute("aria-pressed", "true");
  await page.mouse.up();
  await expect(btn).toHaveAttribute("aria-pressed", "false");

  await page.mouse.down();
  await page.mouse.move(box.x + 228, box.y - 72, { steps: 8 });
  await page.mouse.up();
  await expect(btn).toHaveAttribute("aria-pressed", "false");
  const moved = (await btn.boundingBox())!;
  expect(moved.x - box.x).toBeCloseTo(200, -1);
  await page.reload();
  await expect.poll(async () => Math.abs((await btn.boundingBox())!.x - moved.x)).toBeLessThan(2);
});
