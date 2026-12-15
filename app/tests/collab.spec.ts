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

test("a view-only guest can point with the laser, and sees the host's laser", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.goto("/join?fixture=view");
  await page.getByLabel("Your name").fill("Bea");
  await page.getByRole("button", { name: "Continue in browser" }).click();
  await expect(page.locator(".guest")).toBeVisible();

  // Pointing changes nothing in the note, so a viewer has the laser.
  await page.getByRole("button", { name: "Laser pointer" }).click();
  await page.mouse.move(400, 300);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) await page.mouse.move(400 + i * 10, 300 + i * 4, { steps: 2 });
  // The host sees the guest's laser while it's drawn.
  await expect
    .poll(() =>
      member(page, (m) => {
        const me = m.session.awareness.clientID;
        return [...m.session.awareness.getStates()].some(([c, s]) => c !== me && (s.live as { laser?: { pts: number[] } } | undefined)?.laser?.pts.length);
      }),
    )
    .toBe(true);
  await page.mouse.up();
  expect(await member(page, (m) => m.doc.strokes(0).length)).toBe(0);

  // The host points: the guest's laser layer draws it.
  await page.evaluate(() => {
    const m = (window as unknown as { __strataFixtureMember: { session: { awareness: { setLocalStateField(k: string, v: unknown): void } } } }).__strataFixtureMember;
    m.session.awareness.setLocalStateField("live", { x: 100, y: 100, page: 0, at: Date.now(), laser: { page: 0, style: "ink", color: "#0A84FF", pts: [100, 100, 50, 300, 160, 20, 500, 120, 0], lifted: -1 } });
  });
  const lit = () =>
    page.evaluate(() => {
      const c = document.querySelector("canvas.laser") as HTMLCanvasElement;
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
      return false;
    });
  await expect.poll(lit).toBe(true);
  expect(errors).toEqual([]);
});
