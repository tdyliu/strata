import { expect, test } from "@playwright/test";

test("app shell renders", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Strata" })).toBeVisible();
  await expect(page.getByTestId("format-info")).toHaveText("browser preview");
});
