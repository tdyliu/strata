import { expect, test, type Page } from "@playwright/test";

type Fixture = {
  doc: { strokes(i: number): unknown[]; addPage(at: number): void };
  session: { grant(g: unknown): Promise<void>; awareness: { clientID: number; getStates(): Map<number, { live?: unknown }> } };
};
const member = (page: Page, f: (m: Fixture) => unknown) =>
  page.evaluate(`(${f.toString()})(window.__strataFixtureMember)`);

test("an ink-only guest draws, sees the host, has no text tools, and ends when revoked", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.goto("/join?fixture=edit&perms=ink");
  await page.getByLabel("Your name").fill("Bea");
  await page.getByRole("button", { name: "Continue in browser" }).click();
  const bar = page.locator(".guest");
  await expect(bar).toContainText("Editing a shared note");

  // Tools outside the invite are hidden.
  await expect(page.getByRole("button", { name: "Text box" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Insert" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Lasso" })).toHaveCount(1);

  // The guest's stroke reaches the host, and so does its cursor.
  await page.mouse.move(400, 300);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(400 + i * 8, 300 + i * 3);
  await page.mouse.up();
  await expect.poll(() => member(page, (m) => m.doc.strokes(0).length)).toBe(1);
  await page.mouse.move(500, 380);
  await expect
    .poll(() => member(page, (m) => [...m.session.awareness.getStates()].filter(([c, s]) => c !== m.session.awareness.clientID && s.live).length))
    .toBeGreaterThan(0);

  // The host's change reaches the guest.
  await member(page, (m) => m.doc.addPage(1));
  await expect(page.getByTitle("Pages and page setup")).toContainText("/ 2");

  // Revoking the link ends the guest's session.
  await member(page, (m) => m.session.grant({ t: "revoke", linkId: "fixture" }));
  await expect(bar).toContainText("The host removed you from this note");
  expect(errors).toEqual([]);
});
