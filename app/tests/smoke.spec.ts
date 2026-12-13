import { expect, test, type Page } from "@playwright/test";

const strokes = (page: Page) =>
  page.evaluate(() => (window as unknown as { __strata: { page: { strokes: unknown[] } } }).__strata.page.strokes.length);

test("draw, undo, redo", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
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

  // The rail's Eraser cuts; the whole-stroke eraser is in the picker.
  await page.getByRole("group", { name: "Brushes" }).locator("[aria-pressed=true]").click();
  await page.getByRole("dialog", { name: "Brushes" }).getByRole("button", { name: "Stroke eraser", exact: true }).click();
  await page.mouse.move(400, 360);
  await page.mouse.down();
  await page.mouse.move(500, 240, { steps: 10 });
  await page.mouse.up();
  expect(await strokes(page)).toBe(0);

  // Pressure lives in Settings, under Input.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("tab", { name: "Input" }).click();
  await page.getByRole("button", { name: "Custom" }).click();
  await expect(page.getByRole("button", { name: /^Point at/ })).toHaveCount(5);
  await page.getByRole("button", { name: /^Point at/ }).first().focus();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("button", { name: /^Point at/ })).toHaveCount(4);
  expect(errors).toEqual([]);
});

test("tabs keep separate documents", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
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

  await page.getByRole("button", { name: "New note", exact: true }).click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab", { name: /Untitled/ }).last()).toHaveAttribute("aria-selected", "true");
  expect(await strokes(page)).toBe(0);
  await draw(300);
  expect(await strokes(page)).toBe(1);
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();

  await page.getByRole("tab").first().getByRole("button").first().click();
  expect(await strokes(page)).toBe(2);
  await page.getByRole("button", { name: "Undo" }).click();
  expect(await strokes(page)).toBe(1);

  // Unsaved work asks first (with autosave off: the browser build saves notes now). Cancel keeps the tab; "Don't save" closes it.
  await page.evaluate(() => {
    const t = (window as unknown as { __strataTabs: { list: unknown[]; setAutosave(t: unknown, on: boolean): void } }).__strataTabs;
    for (const tab of t.list) t.setAutosave(tab, false);
  });
  await expect(page.getByRole("button", { name: /^Not saved yet/ })).toBeVisible();
  await page.getByRole("button", { name: "Close Untitled" }).last().click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toHaveText(/Untitled/);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.getByRole("button", { name: "Close Untitled" }).last().click();
  await dialog.getByRole("button", { name: "Don't save" }).click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  expect(await strokes(page)).toBe(1);

  // An empty untitled note closes without asking.
  await page.getByRole("button", { name: "New note", exact: true }).click();
  await page.getByRole("button", { name: "Close Untitled" }).last().click();
  await expect(page.getByRole("tab")).toHaveCount(1);

  // A note with only a text box in it is not empty: closing asks.
  await page.getByRole("button", { name: "New note", exact: true }).click();
  await page.evaluate(() => (window as unknown as { __strata: { addTextBox(t: string): void } }).__strata.addTextBox("Keep me"));
  await page.getByRole("button", { name: "Close Untitled" }).last().click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Don't save" }).click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("pages: add, set up, reorder and delete", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.goto("/");
  const pages = () => page.evaluate(() => (window as unknown as { __strata: { pages: unknown[] } }).__strata.pages.length);
  await page.getByRole("button", { name: /pages, open the page manager/ }).click();
  const sheet = page.getByRole("dialog", { name: "Pages" });
  await sheet.getByRole("button", { name: "Add page" }).click();
  await sheet.getByRole("button", { name: "Add page" }).click();
  await expect(sheet.getByRole("button", { name: /^Page \d/ })).toHaveCount(3);
  expect(await pages()).toBe(3);

  await sheet.getByRole("button", { name: "Page setup" }).click();
  await expect(sheet.getByRole("button", { name: "Infinite canvas" })).toBeDisabled();
  await sheet.getByRole("button", { name: "Lined" }).click();
  await sheet.getByRole("button", { name: "Landscape" }).click();
  const setup = await page.evaluate(() => (window as unknown as { __strata: { setup: object } }).__strata.setup);
  expect(setup).toMatchObject({ landscape: true, template: "lined" });

  await sheet.getByRole("button", { name: "Pages", exact: true }).click();
  await sheet.getByRole("button", { name: /^Page 3/ }).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await sheet.getByRole("button", { name: "Select page 1" }).click();
  await sheet.getByRole("button", { name: "Delete" }).click();
  await expect(sheet.getByRole("button", { name: /^Page \d/ })).toHaveCount(2);
  await sheet.getByRole("button", { name: "Close pages" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: /pages, open the page manager/ })).toContainText("2");
  expect(errors).toEqual([]);
});

/** Reads one device pixel of what was just presented (the drawing buffer is only valid right after render). */
const pixel = (page: import("@playwright/test").Page, x: number, y: number) =>
  page.evaluate(([x, y]) => {
    const e = (window as unknown as { __strata: { render(): void; renderer: { gpu: { gl: WebGL2RenderingContext } } } }).__strata;
    e.render();
    const gl = e.renderer.gpu.gl;
    const d = devicePixelRatio;
    const px = new Uint8Array(4);
    gl.readPixels(Math.round(x * d), gl.drawingBufferHeight - Math.round(y * d), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px[0] + px[1] + px[2];
  }, [x, y]);

async function swipe(page: import("@playwright/test").Page, y: number) {
  await page.mouse.move(350, y);
  await page.mouse.down();
  await page.mouse.move(650, y, { steps: 30 });
  await page.mouse.up();
}

test("brush engine: ribbon pen draws ink; buildup brush darkens where it overlaps", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  const paper = await pixel(page, 500, 300);
  await swipe(page, 300);
  expect(await pixel(page, 500, 300)).toBeLessThan(paper - 200); // dark ink over light paper

  await page.evaluate(() => {
    const e = (window as unknown as { __strata: { set(p: object): void } }).__strata;
    e.set({ color: "#000000", size: 30, brush: { v: 1, name: "Air", buildup: true, flow: 0.03, spacing: 0.05, tip: { hardness: 0, roundness: 1, image: null }, angle: { mode: "fixed", deg: 0 }, scatter: 0, jitter: { size: 0, opacity: 0, hue: 0, angle: 0 }, grain: { image: null, strength: 0, scale: 1, mode: "moving" }, dynamics: { size: { input: "none", curve: { kind: "exp", k: 0 }, min: 0 }, opacity: { input: "none", curve: { kind: "exp", k: 0 }, min: 0 }, flow: { input: "none", curve: { kind: "exp", k: 0 }, min: 0 }, hue: { input: "none", curve: { kind: "exp", k: 0 }, min: 0 } }, tiltWiden: 0, stabilizer: { streamline: 0, lag: 0 }, taper: { in: 0, out: 0 }, size: { min: 1, max: 100, default: 30 }, opacity: 1, blend: "normal", eraser: null } });
  });
  await swipe(page, 420); // one pass
  // One stroke that goes there and back: buildup layers its own dabs, MAX would not.
  await page.mouse.move(350, 520);
  await page.mouse.down();
  await page.mouse.move(650, 520, { steps: 30 });
  await page.mouse.move(350, 520, { steps: 30 });
  await page.mouse.up();
  const once = await pixel(page, 500, 420);
  const twice = await pixel(page, 500, 520);
  expect(once).toBeLessThan(paper - 20);
  expect(twice).toBeLessThan(once - 20);
});

type E = { page: { strokes: { id: string; def: { name: string } }[] }; undo(): void };
const strokeList = (page: import("@playwright/test").Page) =>
  page.evaluate(() => (window as unknown as { __strata: E }).__strata.page.strokes.map((s) => ({ id: s.id, name: s.def.name })));

test("picks a brush from the picker in two taps", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  await page.getByRole("group", { name: "Brushes" }).locator("[aria-pressed=true]").click();
  await page.getByRole("dialog", { name: "Brushes" }).getByRole("button", { name: "Fountain", exact: true }).click();
  await page.mouse.move(450, 300); // right of the open picker
  await page.mouse.down();
  await page.mouse.move(750, 300, { steps: 30 });
  await page.mouse.up();
  expect((await strokeList(page)).at(-1)?.name).toBe("Fountain");
  await expect(page.getByRole("dialog", { name: "Brushes" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("partial eraser cuts a stroke in two; one undo restores it", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  await swipe(page, 300);
  const [orig] = await strokeList(page);
  await page.getByRole("group", { name: "Brushes" }).getByRole("button", { name: "Eraser", exact: true }).click();
  await page.mouse.move(500, 250);
  await page.mouse.down();
  await page.mouse.move(500, 350, { steps: 10 });
  await page.mouse.up();
  const cut = await strokeList(page);
  expect(cut).toHaveLength(2);
  expect(cut.every((s) => s.id !== orig.id)).toBe(true);
  await page.evaluate(() => (window as unknown as { __strata: E }).__strata.undo());
  expect((await strokeList(page)).map((s) => s.id)).toEqual([orig.id]);
});

test("erasing along a stroke stores one edit, not a copy per pointer sample", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  await swipe(page, 300);
  const [orig] = await strokeList(page);
  const structs = () =>
    page.evaluate(() => {
      const d = (window as unknown as { __strata: { doc: { ydoc: { store: { clients: Map<number, unknown[]> } } } } }).__strata.doc;
      return [...d.ydoc.store.clients.values()].reduce((n, c) => n + c.length, 0);
    });
  const before = await structs();
  await page.getByRole("group", { name: "Brushes" }).getByRole("button", { name: "Eraser", exact: true }).click();
  await page.mouse.move(420, 300);
  await page.mouse.down();
  await page.mouse.move(580, 300, { steps: 40 });
  await page.mouse.up();
  expect(await strokeList(page)).toHaveLength(2);
  expect((await structs()) - before).toBeLessThan(40);
  await page.evaluate(() => (window as unknown as { __strata: E }).__strata.undo());
  expect((await strokeList(page)).map((s) => s.id)).toEqual([orig.id]);
});

test("editor change re-renders scratch pad", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  await page.getByRole("group", { name: "Brushes" }).getByRole("button", { name: "Fineliner", exact: true }).click();
  await page.getByRole("group", { name: "Brushes" }).getByRole("button", { name: "Fineliner", exact: true }).click();
  await page.getByRole("dialog", { name: "Brushes" }).getByRole("button", { name: "Edit" }).click();
  const editor = page.getByRole("dialog", { name: "Edit brush" });
  const pad = editor.getByTestId("scratch");
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 20, box.y + box.height / 2, { steps: 20 });
  await page.mouse.up();
  type S = { __strataScratch: { page: { strokes: { bbox: Float32Array }[] } } };
  const height = () => page.evaluate(() => {
    const b = (window as unknown as S).__strataScratch.page.strokes[0].bbox;
    return b[3] - b[1];
  });
  const before = await height();
  await editor.getByText("Size and opacity").click();
  const slider = editor.getByRole("slider", { name: "Default size" });
  await slider.focus();
  await page.keyboard.press("End");
  await expect.poll(height).toBeGreaterThan(before * 2);
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowLeft");
  // Edits rebuild the throwaway page instead of piling up undo history on it.
  const history = await page.evaluate(() => (window as unknown as { __strataScratch: { doc: { undo: { undoStack: unknown[] } } } }).__strataScratch.doc.undo.undoStack.length);
  expect(history).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test("sliders keep sliding off the track, more slowly the further away", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  const slot = page.getByRole("group", { name: "Brushes" }).getByRole("button", { name: "Fineliner", exact: true });
  await slot.click();
  await slot.click();
  await page.getByRole("dialog", { name: "Brushes" }).getByRole("button", { name: "Edit" }).click();
  const editor = page.getByRole("dialog", { name: "Edit brush" });
  await editor.getByText("Size and opacity").click();
  const slider = editor.getByRole("slider", { name: "Opacity", exact: true });
  await slider.scrollIntoViewIfNeeded();
  const b = (await slider.boundingBox())!;
  const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
  const value = async () => Number(await slider.inputValue());
  async function drag(off: number) {
    await page.mouse.move(cx, cy);
    await page.mouse.down(); // jumps to the middle
    const start = await value();
    await page.mouse.move(cx, cy + off, { steps: 5 }); // straight off the track: no change
    expect(await value()).toBe(start);
    await page.mouse.move(cx + 40, cy + off, { steps: 10 });
    await page.mouse.up();
    return (await value()) - start;
  }
  const on = await drag(0);
  const off = await drag(180);
  expect(on).toBeGreaterThan(0);
  expect(off).toBeGreaterThan(0);
  expect(off).toBeLessThan(on / 2);
});

test("frame rate option caps panning frames; default is uncapped", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  const frames = () =>
    page.evaluate(
      () =>
        new Promise<number>((done) => {
          const e = (window as unknown as { __strata: { view: { x: number }; setView(v: object): void; renderer: { present(...a: unknown[]): void } } }).__strata;
          const r = e.renderer, present = r.present.bind(r);
          let n = 0;
          r.present = (...a: unknown[]) => (n++, present(...a));
          const v0 = e.view, t0 = performance.now();
          const step = () => {
            e.setView({ ...v0, x: v0.x + (performance.now() - t0) / 10 });
            if (performance.now() - t0 < 1000) requestAnimationFrame(step);
            else (r.present = present, done(n));
          };
          requestAnimationFrame(step);
        }),
    );
  const free = await frames();
  await page.evaluate(() => (window as unknown as { __strataLibrary: { setPref(k: string, v: number): void } }).__strataLibrary.setPref("fps", 30));
  const capped = await frames();
  expect(capped).toBeLessThanOrEqual(32);
  // CI renders in software at 20-45 fps, so "uncapped is faster" is only checkable on a machine that outruns the cap.
  if (free > 45) expect(capped).toBeLessThan(free - 8);
});

test("pen eraser end cuts by default; the option makes it delete whole strokes", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  const penErase = (x: number) =>
    page.evaluate((x) => {
      const c = document.querySelector("[data-testid=canvas]") as HTMLCanvasElement;
      c.setPointerCapture = () => {};
      const ev = (type: string, x: number, y: number, buttons: number) =>
        c.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 9, pointerType: "pen", pressure: 0.5, buttons, button: type === "pointermove" ? -1 : 5, bubbles: true }));
      ev("pointerdown", x, 250, 32);
      for (let i = 1; i <= 10; i++) ev("pointermove", x, 250 + i * 10, 32);
      ev("pointerup", x, 350, 0);
    }, x);
  await swipe(page, 300);
  await penErase(500);
  expect(await strokes(page)).toBe(2);

  await page.evaluate(() => (window as unknown as { __strataLibrary: { setPref(k: string, v: string): void } }).__strataLibrary.setPref("penButton", "erase-whole"));
  await penErase(420); // across the left piece
  expect(await strokes(page)).toBe(1); // the stroke it touched is gone whole
});

test("layers panel adds and hides a layer", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /^Layers/ }).click();
  const panel = page.getByRole("dialog", { name: "Layers" });
  await panel.getByRole("button", { name: "Add layer" }).click();
  await expect(page.locator(".badge")).toHaveText("2");
  await panel.getByRole("button", { name: "Hide Layer 2" }).click();
  await expect(panel.getByRole("button", { name: "Show Layer 2" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("the rail docks to the right and stays there", async ({ page }) => {
  await page.goto("/");
  const grip = page.getByRole("button", { name: "Collapse the toolbar" });
  await grip.scrollIntoViewIfNeeded();
  const box = (await grip.boundingBox())!;
  const vw = page.viewportSize()!.width;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(vw / 2, box.y, { steps: 4 });
  await page.mouse.move(vw - 5, box.y, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".rail")).toHaveAttribute("data-edge", "right");
  await page.reload();
  await expect(page.locator(".rail")).toHaveAttribute("data-edge", "right");
  const rail = (await page.locator(".rail").boundingBox())!;
  expect(rail.x + rail.width).toBeGreaterThan(vw - 30);
});

test("the toolbar resizes from its edge tab and the interface scales", async ({ page }) => {
  await page.goto("/");
  const tab = page.getByRole("slider", { name: "Toolbar size" });
  const w0 = (await page.locator(".rail").boundingBox())!.width;
  const b = (await tab.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 15, b.y + b.height / 2, { steps: 3 });
  await page.mouse.up();
  const w1 = (await page.locator(".rail").boundingBox())!.width;
  expect(w1).toBeGreaterThan(w0 + 8);
  await page.reload();
  expect((await page.locator(".rail").boundingBox())!.width).toBeCloseTo(w1, 0);
  // Interface size grows every control, the toolbar included.
  await page.evaluate(() => (window as any).__strataLibrary.setPref("uiScale", 1.3));
  expect((await page.locator(".rail").boundingBox())!.width).toBeGreaterThan(w1 * 1.2);
});

test("settings open over the note and sizes apply live", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  const sheet = page.getByRole("dialog", { name: "Settings" });
  await expect(sheet).toBeVisible();
  const w0 = (await page.locator(".rail").boundingBox())!.width;
  const slider = sheet.getByRole("slider", { name: "Interface size" });
  const at = (await slider.boundingBox())!;
  await slider.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect(sheet.locator("output").first()).toHaveText("120%");
  // The page behind grows while the sheet stays open over it.
  expect((await page.locator(".rail").boundingBox())!.width).toBeGreaterThan(w0 * 1.1);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  expect(await page.evaluate(() => (window as any).__strataLibrary.prefs.uiScale)).toBeCloseTo(1.2);
  expect(at.width).toBeGreaterThan(100);
});

test("right-click opens the tool wheel", async ({ page }) => {
  await page.goto("/");
  const canvas = page.getByTestId("canvas");
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  const wheel = page.getByRole("dialog", { name: "Tool wheel" });
  await expect(wheel).toBeVisible();
  await wheel.getByRole("button", { name: "Lasso" }).click();
  await expect(wheel).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __strata: { tool: string } }).__strata.tool)).toBe("lasso");
});

test("open a PDF, draw, export a Universal PDF", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const src = await PDFDocument.create();
  const p = src.addPage([612, 792]);
  p.drawText("Worksheet", { x: 72, y: 700, size: 24, font: await src.embedFont(StandardFonts.Helvetica) });
  const bytes = [...(await src.save())];

  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  await page.waitForFunction(() => "__strataTabs" in window);
  await page.evaluate(async (b) => {
    const tabs = (window as unknown as { __strataTabs: { openPdf(path: string, bytes: Uint8Array): Promise<void> } }).__strataTabs;
    await tabs.openPdf("Worksheet.pdf", new Uint8Array(b));
  }, bytes);
  await expect(page.getByRole("button", { name: "Select text" })).toBeVisible();

  await page.mouse.move(400, 300);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(400 + i * 10, 300 + Math.sin(i / 3) * 40);
  await page.mouse.up();
  expect(await strokes(page)).toBe(1);

  await page.keyboard.press("Control+E");
  const sheet = page.getByRole("dialog", { name: /^Export/ });
  await sheet.getByText("Universal PDF").click();
  const [download] = await Promise.all([page.waitForEvent("download"), sheet.getByRole("button", { name: "Export…" }).click()]);
  expect(download.suggestedFilename()).toBe("Worksheet.pdf");
  const out = await (await download.createReadStream()).toArray();
  const pdf = new Uint8Array(out.flatMap((c: Uint8Array) => [...c]));
  expect(pdf.length).toBeGreaterThan(500);
  expect(new TextDecoder().decode(pdf.subarray(0, 5))).toBe("%PDF-");
  expect(errors).toEqual([]);
});

test("objects draw under ink", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  await page.evaluate(() => {
    type V = { x: number; y: number; scale: number };
    const e = (window as unknown as { __strata: { view: V; page: { rect: { x: number; y: number } }; doc: { addItem(p: number, it: object): string }; set(p: object): void } }).__strata;
    const wx = (500 - e.view.x) / e.view.scale - e.page.rect.x;
    const wy = (320 - e.view.y) / e.view.scale - e.page.rect.y;
    const style = { font: "sans", size: 80, color: "#FF0000", align: "left", bold: false, italic: false };
    e.doc.addItem(0, { kind: "text", text: String.fromCharCode(0x2588).repeat(3), style, x: wx, y: wy, w: 300 / e.view.scale, h: 110 / e.view.scale, rot: 0, opacity: 1 });
    e.set({ color: "#000000", size: 20 });
  });
  const rgb = (x: number, y: number) =>
    page.evaluate(([x, y]) => {
      const e = (window as unknown as { __strata: { render(): void; renderer: { gpu: { gl: WebGL2RenderingContext } } } }).__strata;
      e.render();
      const gl = e.renderer.gpu.gl;
      const px = new Uint8Array(4);
      gl.readPixels(Math.round(x * devicePixelRatio), gl.drawingBufferHeight - Math.round(y * devicePixelRatio), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return [px[0], px[1], px[2]];
    }, [x, y]);
  await expect.poll(async () => (await rgb(500, 330))[1], { timeout: 10000 }).toBeLessThan(80); // red text arrived
  expect((await rgb(500, 330))[0]).toBeGreaterThan(180);
  await swipe(page, 300);
  const crossed = await rgb(500, 300);
  expect(crossed[0]).toBeLessThan(200); // the (pencil) ink darkens the text: it is on top
  expect((await rgb(450, 350))[0]).toBeGreaterThan(180); // text stays where there's no ink
});

test("type a text box", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  await page.getByRole("button", { name: "Text box", exact: true }).click();
  await page.mouse.click(500, 300);
  const box = page.getByRole("textbox", { name: "Text box" });
  await expect(box).toBeFocused();
  await page.keyboard.type("Hello");
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  type E = { page: { items: { kind: string; text: string }[] }; undo(): void };
  const items = () => page.evaluate(() => (window as unknown as { __strata: E }).__strata.page.items.map((i) => ({ kind: i.kind, text: i.text })));
  expect(await items()).toEqual([{ kind: "text", text: "Hello" }]);
  await page.getByRole("button", { name: "Undo" }).click();
  expect(await items()).toEqual([]);
});

test("lasso moves ink and a text box together", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  type E = {
    addTextBox(t: string): void;
    set(p: object): void;
    page: { items: { x: number; y: number }[]; strokes: unknown[] };
    view: { x: number; y: number; scale: number };
    sel: { ids: string[]; items: string[] } | null;
  };
  const at = await page.evaluate(() => {
    const e = (window as unknown as { __strata: E }).__strata;
    e.addTextBox("Lasso me");
    const it = e.page.items[0];
    return { x: e.view.x + it.x * e.view.scale, y: e.view.y + it.y * e.view.scale, x0: it.x };
  });
  const box = await page.locator("canvas").first().boundingBox();
  const cx = box!.x + at.x, cy = box!.y + at.y;
  // A short stroke just under the text.
  await page.mouse.move(cx - 60, cy + 30);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(cx - 60 + i * 12, cy + 30);
  await page.mouse.up();
  await page.getByRole("button", { name: "Lasso", exact: true }).click();
  // Lasso around both.
  const ring: [number, number][] = [[-300, -40], [300, -40], [300, 70], [-300, 70], [-300, -40]];
  await page.mouse.move(cx + ring[0][0], cy + ring[0][1]);
  await page.mouse.down();
  for (const [dx, dy] of ring.slice(1)) await page.mouse.move(cx + dx, cy + dy, { steps: 8 });
  await page.mouse.up();
  const sel = await page.evaluate(() => (window as unknown as { __strata: E }).__strata.sel);
  expect(sel?.ids.length).toBe(1);
  expect(sel?.items.length).toBe(1);
  // Drag it right by 100 px.
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 100, cy, { steps: 6 });
  await page.mouse.up();
  const moved = await page.evaluate(() => {
    const e = (window as unknown as { __strata: E }).__strata;
    return (e.page.items[0].x - 0) * 1;
  });
  const scale = await page.evaluate(() => (window as unknown as { __strata: E }).__strata.view.scale);
  expect(moved).toBeCloseTo(at.x0 + 100 / scale, 0);
  await expect(page.getByRole("button", { name: "Edit text" })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  const back = await page.evaluate(() => (window as unknown as { __strata: E }).__strata.page.items[0].x);
  expect(back).toBeCloseTo(at.x0, 3);
});

test("lasso tap on a text box offers Edit text", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  type E = { addTextBox(t: string): void; page: { items: { x: number; y: number }[] }; view: { x: number; y: number; scale: number } };
  const at = await page.evaluate(() => {
    const e = (window as unknown as { __strata: E }).__strata;
    e.addTextBox("Tap me");
    const it = e.page.items[0];
    return { x: e.view.x + it.x * e.view.scale, y: e.view.y + it.y * e.view.scale };
  });
  const box = await page.locator("canvas").first().boundingBox();
  await page.getByRole("button", { name: "Lasso", exact: true }).click();
  await page.mouse.click(box!.x + at.x, box!.y + at.y);
  await page.getByRole("button", { name: "Edit text" }).click();
  await expect(page.getByRole("textbox", { name: "Text box" })).toHaveValue("Tap me");
});

test("crop an image from its left edge", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  const b64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 400;
    c.height = 200;
    const g = c.getContext("2d")!;
    g.fillStyle = "#c33";
    g.fillRect(0, 0, 400, 200);
    return c.toDataURL("image/png").split(",")[1];
  });
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator('input[type="file"]').setInputFiles({ name: "red.png", mimeType: "image/png", buffer: (globalThis as unknown as { Buffer: { from(s: string, e: string): never } }).Buffer.from(b64, "base64") });
  type E = { page: { items: { kind: string; x: number; y: number; w: number; crop?: number[] }[] }; view: { x: number; y: number; scale: number } };
  await page.waitForFunction(() => (window as unknown as { __strata: E }).__strata.page.items.length === 1);
  const at = await page.evaluate(() => {
    const e = (window as unknown as { __strata: E }).__strata;
    const it = e.page.items[0];
    return { x: e.view.x + it.x * e.view.scale, y: e.view.y + it.y * e.view.scale, w0: it.w, x0: it.x, s: e.view.scale };
  });
  const box = await page.locator("canvas").first().boundingBox();
  await page.getByRole("button", { name: "Lasso", exact: true }).click();
  await page.mouse.click(box!.x + at.x, box!.y + at.y);
  await page.getByRole("button", { name: "Crop" }).click();
  const edge = page.getByRole("button", { name: "Crop left edge" });
  const eb = (await edge.boundingBox())!;
  const dx = (at.w0 / 4) * at.s;
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2);
  await page.mouse.down();
  await page.mouse.move(eb.x + eb.width / 2 + dx, eb.y + eb.height / 2, { steps: 5 });
  await page.mouse.up();
  const it = await page.evaluate(() => (window as unknown as { __strata: E }).__strata.page.items[0]);
  expect(it.crop?.[0]).toBeCloseTo(0.25, 2);
  expect(it.w).toBeCloseTo(at.w0 * 0.75, 0);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  const back = await page.evaluate(() => (window as unknown as { __strata: E }).__strata.page.items[0]);
  expect(back.crop).toBeUndefined();
  expect(back.w).toBeCloseTo(at.w0, 3);
});

test("convert lassoed ink to an image", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  const box = (await page.locator("canvas").first().boundingBox())!;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx - 60, cy);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(cx - 60 + i * 12, cy + (i % 2) * 10);
  await page.mouse.up();
  await page.getByRole("button", { name: "Lasso", exact: true }).click();
  const ring: [number, number][] = [[-120, -60], [120, -60], [120, 60], [-120, 60], [-120, -60]];
  await page.mouse.move(cx + ring[0][0], cy + ring[0][1]);
  await page.mouse.down();
  for (const [dx, dy] of ring.slice(1)) await page.mouse.move(cx + dx, cy + dy, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("button", { name: "Convert to image" }).click();
  type E = { page: { items: { kind: string }[]; strokes: unknown[] } };
  await page.waitForFunction(() => (window as unknown as { __strata: E }).__strata.page.items.length === 1);
  const r = await page.evaluate(() => {
    const e = (window as unknown as { __strata: E }).__strata;
    return { kinds: e.page.items.map((i) => i.kind), strokes: e.page.strokes.length };
  });
  expect(r).toEqual({ kinds: ["image"], strokes: 0 });
  await page.getByRole("button", { name: "Undo" }).click();
  const u = await page.evaluate(() => {
    const e = (window as unknown as { __strata: E }).__strata;
    return { items: e.page.items.length, strokes: e.page.strokes.length };
  });
  expect(u).toEqual({ items: 0, strokes: 1 });
});

test("revision browser: scrub to first tick shows the old page, Restore applies it, Ctrl+Z reverts", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  await page.goto("/");
  await expect(page.getByTestId("canvas")).toBeVisible();
  const draw = async (y: number) => {
    await page.mouse.move(300, y);
    await page.mouse.down();
    await page.mouse.move(500, y + 20, { steps: 8 });
    await page.mouse.up();
  };
  await draw(250);
  // A revision with one stroke, as a save would make.
  await page.evaluate(() => {
    const t = (window as any).__strataTabs.active;
    t.files.set("snapshots/1000.ysnap", t.doc.snapshot());
  });
  await draw(350);
  await draw(450);
  expect(await strokes(page)).toBe(3);

  await page.keyboard.press("Control+h");
  const bar = page.getByRole("dialog", { name: "Revision history" });
  await expect(bar).toBeVisible();
  const slider = bar.getByRole("slider", { name: "Revision" });
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(bar.getByText(/unknown device/)).toBeVisible();
  await expect.poll(() => strokes(page)).toBe(1); // the preview

  await bar.getByRole("button", { name: "Restore" }).click();
  await expect(bar).toBeHidden();
  expect(await strokes(page)).toBe(1);
  await page.keyboard.press("Control+z");
  expect(await strokes(page)).toBe(3);
  expect(errors).toEqual([]);
});

test("a resting palm changes nothing; fingers still work once the pen is away", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  const r = await page.evaluate(async () => {
    type View = { x: number; y: number; scale: number };
    const engine = (window as unknown as { __strata: { view: View; lassoing: unknown; page: { strokes: unknown[] }; set(p: object): void } }).__strata;
    const c = document.querySelector("[data-testid=canvas]") as HTMLCanvasElement;
    c.setPointerCapture = () => {};
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const ev = (type: string, kind: string, id: number, x: number, y: number, size = 30, buttons = 1) =>
      c.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: id, pointerType: kind, pressure: 0.5, width: size, height: size, buttons, button: type === "pointermove" ? -1 : 0, bubbles: true }));
    const look = () => JSON.stringify([engine.view, engine.page.strokes.length, !!engine.lassoing]);
    const hover = () => ev("pointermove", "pen", 1, 500, 300, 1, 0);
    const away = async () => {
      ev("pointerleave", "pen", 1, 500, 300, 1, 0);
      await wait(350);
    };
    const land = (id: number, x = 600) => ev("pointerdown", "touch", id, x, 450);
    const drift = (id: number, grow = 0, x = 600) => {
      for (let i = 1; i <= 5; i++) ev("pointermove", "touch", id, x + i * 5, 450 + i * 5, 30 + i * grow);
    };
    const lift = (id: number) => ev("pointerup", "touch", id, 625, 475, 30, 0);

    ev("pointerdown", "pen", 1, 400, 250);
    for (let i = 1; i <= 10; i++) ev("pointermove", "pen", 1, 400 + i * 10, 250);
    ev("pointerup", "pen", 1, 500, 250, 1, 0);
    const start = look();
    const out: Record<string, boolean> = {};

    land(5); land(6, 660); drift(6, 0, 660);
    out.drift = look() === start;
    lift(5); lift(6);
    land(5); land(6, 660); await wait(60); lift(5); lift(6);
    out.brush = look() === start; // not a two-finger undo
    land(5);
    for (let i = 0; i < 14; i++) { hover(); await wait(50); }
    out.rest = look() === start; // not a finger hold
    lift(5);

    await away();
    land(5); land(6, 660);
    ev("pointermove", "touch", 5, 608, 458); ev("pointermove", "touch", 6, 670, 460);
    out.settle = look() === start; // rolls a little as it comes to rest
    ev("pointercancel", "touch", 5, 608, 458); ev("pointercancel", "touch", 6, 670, 460);

    // The palm got there first and moved the page: it goes back however the palm is found out.
    const found: Record<string, () => void> = {
      penDown: () => ev("pointerdown", "pen", 1, 400, 900),
      penHover: hover,
      systemCancel: () => ev("pointercancel", "touch", 5, 625, 475),
    };
    for (const [how, f] of Object.entries(found)) {
      await away();
      land(5); drift(5);
      const panned = look() !== start;
      f();
      out[how] = panned && look() === start;
      ev("pointercancel", "pen", 1, 400, 900, 1, 0);
      lift(5);
    }

    await away();
    const before = JSON.stringify(engine.view);
    land(5); drift(5, 10);
    out.grew = JSON.stringify(engine.view) === before;
    lift(5);

    land(5); drift(5);
    out.fingerPans = JSON.stringify(engine.view) !== before;
    lift(5);
    land(5); land(6, 660); await wait(60); lift(5); lift(6);
    out.tapUndoes = engine.page.strokes.length === 0;
    return out;
  });
  expect(r).toEqual({ drift: true, brush: true, rest: true, settle: true, penDown: true, penHover: true, systemCancel: true, grew: true, fingerPans: true, tapUndoes: true });
});

test("a fast pen doesn't redraw for every event; a screen with one touch size still pans", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  const r = await page.evaluate(async () => {
    const engine = (window as unknown as { __strata: { view: object; render(): void; penSeen: boolean; page: { strokes: { points: number[] }[] } } }).__strata;
    const c = document.querySelector("[data-testid=canvas]") as HTMLCanvasElement;
    c.setPointerCapture = () => {};
    const ev = (type: string, kind: string, x: number, y: number, size: number, buttons = 1) =>
      c.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 3, pointerType: kind, pressure: 0.5, width: size, height: size, buttons, button: type === "pointermove" ? -1 : 0, bubbles: true }));
    let renders = 0;
    const render = engine.render.bind(engine);
    engine.render = () => (renders++, render());
    const t0 = performance.now();
    ev("pointerdown", "pen", 400, 250, 1);
    for (let i = 1; i <= 400; i++) ev("pointermove", "pen", 400 + i / 2, 250, 1);
    const ms = performance.now() - t0;
    const during = renders;
    ev("pointerup", "pen", 600, 250, 1, 0);
    ev("pointerleave", "pen", 600, 250, 1, 0);
    await new Promise((r) => setTimeout(r, 350));
    const before = JSON.stringify(engine.view);
    ev("pointerdown", "touch", 600, 400, 50);
    for (let i = 1; i <= 5; i++) ev("pointermove", "touch", 600, 400 + i * 10, 50);
    ev("pointerup", "touch", 600, 450, 50, 0);
    return { throttled: during <= ms / 7 + 2, strokes: engine.page.strokes.length, panned: JSON.stringify(engine.view) !== before };
  });
  expect(r).toEqual({ throttled: true, strokes: 1, panned: true });
});

test("a resize while the notes list is open doesn't move the ink off the pen", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto("/");
  await page.waitForFunction(() => "__strata" in window);
  await page.getByRole("button", { name: /notes|library|home/i }).first().click();
  await expect(page.getByTestId("canvas")).toHaveClass(/behind/);
  await page.waitForTimeout(400); // the list's opening transition
  await page.setViewportSize({ width: 1300, height: 800 });
  const measured = () =>
    page.evaluate(() => {
      const r = (window as unknown as { __strata: { rect: DOMRect } }).__strata.rect;
      return [r.left, r.top, r.width, r.height];
    });
  await expect.poll(measured).toEqual([0, 0, 1300, 800]);
});
