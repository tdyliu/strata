import { expect, test, type Page } from "@playwright/test";

const strokes = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strata: { page: { strokes: unknown[] } } }).__strata.page.strokes.length);

test("draw, undo, redo", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();

  await page.mouse.move(400, 300);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(400 + i * 10, 300 + Math.sin(i / 3) * 40);
  await page.mouse.up();
  expect(await strokes(page)).toBe(1);

  await page.getByRole("button", { name: "Undo" }).click();
  expect(await strokes(page)).toBe(0);
  await page.getByRole("button", { name: "Redo" }).click();
  expect(await strokes(page)).toBe(1);

  await page.getByRole("button", { name: "Eraser" }).click();
  await page.mouse.move(400, 360);
  await page.mouse.down();
  await page.mouse.move(500, 240, { steps: 10 });
  await page.mouse.up();
  expect(await strokes(page)).toBe(0);

  await page.getByRole("button", { name: "Pressure response" }).click();
  await page.getByRole("button", { name: "Custom" }).click();
  await expect(page.getByRole("button", { name: /^Point at/ })).toHaveCount(5);
  await page.getByRole("button", { name: /^Point at/ }).first().focus();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("button", { name: /^Point at/ })).toHaveCount(4);
  expect(errors).toEqual([]);
});

test("tabs keep separate documents", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  const draw = async (y: number) => {
    await page.mouse.move(400, y);
    await page.mouse.down();
    await page.mouse.move(600, y + 20, { steps: 12 });
    await page.mouse.up();
  };
  await expect(page.getByRole("tab")).toHaveCount(1);
  await draw(300);
  await draw(400);
  await expect(page.getByRole("tab").first().getByLabel("unsaved changes")).toBeVisible();

  await page.getByRole("button", { name: "New note" }).click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab", { name: /Untitled 2/ })).toHaveAttribute("aria-selected", "true");
  expect(await strokes(page)).toBe(0);
  await draw(300);
  expect(await strokes(page)).toBe(1);
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();

  await page.getByRole("tab").first().getByRole("button").first().click();
  expect(await strokes(page)).toBe(2);
  await page.getByRole("button", { name: "Undo" }).click();
  expect(await strokes(page)).toBe(1);

  // Unsaved work asks first. Cancel keeps the tab; "Don't save" closes it.
  await expect(page.getByRole("button", { name: "Not saved to a file yet" })).toBeVisible();
  await page.getByRole("button", { name: "Close Untitled 2" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toHaveText(/Untitled 2/);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.getByRole("button", { name: "Close Untitled 2" }).click();
  await dialog.getByRole("button", { name: "Don't save" }).click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  expect(await strokes(page)).toBe(1);

  // An empty untitled note closes without asking.
  await page.getByRole("button", { name: "New note" }).click();
  await page.getByRole("button", { name: "Close Untitled 2" }).click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  expect(errors).toEqual([]);
});
