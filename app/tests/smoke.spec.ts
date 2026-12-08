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
