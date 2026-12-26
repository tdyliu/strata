import { expect, test, type Browser, type Page } from "@playwright/test";
import { FakeGraph } from "../src/lib/web/sync/fake-graph";

// OneDrive sync in the web app (docs/WEB-APP.md, phase 3), against a stand-in for Microsoft's servers.
// The build needs VITE_STRATA_FIXTURE=1, which playwright.config.ts sets, for its stand-in client ID.
const strokes = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strata: { page: { strokes: unknown[] } } }).__strata.page.strokes.length);

async function draw(page: Page, y: number) {
  await page.mouse.move(400, y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) await page.mouse.move(400 + i * 10, y + i);
  await page.mouse.up();
}

/** A device of its own, talking to `g`. Every device's token works, as with real sign-ins. */
async function device(browser: Browser, g: FakeGraph, errors: string[]): Promise<Page> {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*, authorization, content-type, content-range, if-match", "Access-Control-Allow-Methods": "*, GET, POST, PUT, PATCH, DELETE" };
  await context.route(/login\.microsoftonline\.com|graph\.microsoft\.com|download\.test|upload\.test/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (url.pathname.endsWith("/authorize")) {
      const q = url.searchParams;
      g.challenge = q.get("code_challenge")!;
      const back = `${q.get("redirect_uri")}#${new URLSearchParams({ code: "code-1", state: q.get("state")! })}`;
      return route.fulfill({ contentType: "text/html", body: `<title>Sign in</title><script>location.replace(${JSON.stringify(back)})</script>` });
    }
    if (expired) return route.fulfill(url.hostname.startsWith("login") ? { status: 400, headers: cors, json: { error: "invalid_grant" } } : { status: 401, headers: cors, json: {} });
    const headers = await req.allHeaders();
    let body: BodyInit | undefined = (req.postDataBuffer() as BodyInit | null) ?? undefined;
    if (url.pathname.endsWith("/token") && req.postData()?.includes("refresh_token")) body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: g.refresh });
    if (headers.authorization) headers.authorization = `Bearer ${g.access}`;
    const pick = Object.fromEntries(["authorization", "if-match", "content-range"].filter((k) => headers[k]).map((k) => [k, headers[k]]));
    const r = await g.fetch(url.href, { method: req.method(), headers: pick, body });
    await route.fulfill({ status: r.status, headers: { ...cors, "Content-Type": r.headers.get("content-type") ?? "application/octet-stream" }, body: (await import("node:buffer" as string)).Buffer.from(await r.arrayBuffer()) });
  });
  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  await page.waitForFunction(() => "__strata" in window);
  return page;
}

/** The note's card in the library (the tab behind it has the same name). */
const inLibrary = (page: Page) => page.getByRole("region", { name: "Library" }).getByRole("button", { name: /^Untitled/ });

/** Every token is refused, as after Microsoft's day for browsers. */
let expired = false;

async function signIn(page: Page) {
  await page.keyboard.press("Control+,");
  await page.getByRole("tab", { name: "Sync" }).click();
  await page.getByRole("button", { name: "Sign in with Microsoft" }).click();
  await expect(page.getByText(/^Signed in to OneDrive/)).toBeVisible({ timeout: 15_000 });
  expect(new URL(page.url()).hash).toBe(""); // the reply's code doesn't stay in the address
}

test("a note drawn in one web app reaches another through OneDrive, and ink comes back live", async ({ browser }, info) => {
  test.setTimeout(90_000);
  const g = new FakeGraph();
  const errors: string[] = [];
  const a = await device(browser, g, errors);
  await draw(a, 300);
  await signIn(a);
  await a.getByRole("button", { name: "Library" }).click();
  await a.getByLabel("Sync this folder").check();
  await a.screenshot({ path: info.outputPath("library.png") });
  await expect.poll(() => g.files().filter((f) => !f.startsWith(".")), { timeout: 20_000 }).toEqual(["Untitled.strata"]);

  const b = await device(browser, g, errors);
  await signIn(b);
  await b.getByRole("button", { name: "Library" }).click();
  await inLibrary(b).click({ timeout: 20_000 });
  await expect.poll(() => strokes(b), { timeout: 10_000 }).toBe(1);

  // Both have it open now. A's page must be in front to look for changes.
  await inLibrary(a).click();
  await expect.poll(() => strokes(a), { timeout: 10_000 }).toBe(1);
  await draw(b, 420);
  await expect.poll(() => strokes(a), { timeout: 30_000 }).toBe(2);

  // The sign-in runs out: the user hears about it, and signing in again carries on.
  expired = true;
  await expect(a.getByText(/OneDrive sync has paused/)).toBeVisible({ timeout: 30_000 });
  expired = false;
  await signIn(a);

  // Signed out: the note stays, and nothing more is sent.
  await a.keyboard.press("Control+,");
  await a.getByRole("tab", { name: "Sync" }).click();
  await expect(a.getByText("Signed in as Test Person")).toBeVisible();
  await a.screenshot({ path: info.outputPath("settings.png") });
  await a.getByRole("button", { name: "Sign out" }).click();
  await expect(a.getByRole("button", { name: "Sign in with Microsoft" })).toBeVisible();
  expect(errors).toEqual([]);
});
