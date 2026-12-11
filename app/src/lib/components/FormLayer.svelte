<script lang="ts">
  import { readBg } from "$lib/doc/background";
  import type { NoteDoc } from "$lib/doc/note";
  import { origin } from "$lib/doc/paper";
  import { toScreen } from "$lib/ink/camera";
  import type { EngineState, InkEngine } from "$lib/ink/engine";
  import { pdfDoc } from "$lib/pdf/bg";
  import { fieldValue, pageFields, setField, type Field } from "$lib/pdf/forms";

  let { engine, s }: { engine: InkEngine; s: EngineState } = $props();

  /** Fields per PDF page and rotation, loaded once. */
  const cache = new Map<string, Field[] | "loading">();
  let loaded = $state(0);
  /** Bumped on every page change, so values follow undo and other edits. */
  let rev = $state(0);

  const doc = $derived((void s, engine.doc)) as NoteDoc;
  $effect(() => {
    const pages = doc.pages;
    const bump = () => rev++;
    pages.observeDeep(bump);
    return () => pages.unobserveDeep(bump);
  });

  function fieldsFor(key: string, asset: string, index: number, rotate: number): Field[] {
    const c = cache.get(key);
    if (c && c !== "loading") return c;
    if (!c) {
      cache.set(key, "loading");
      void pdfDoc(asset)
        .then((pdf) => pdf.getPage(index + 1))
        .then((page) => pageFields(page, rotate))
        .catch(() => [])
        .then((f) => {
          cache.set(key, f);
          loaded++;
        });
    }
    return [];
  }

  /** PDF pages on screen with fields, each with its CSS matrix. */
  const shown = $derived.by(() => {
    void loaded;
    void s.pages;
    const r = engine.canvas.getBoundingClientRect();
    const c = Math.cos(s.view.angle) * s.view.scale;
    const n = Math.sin(s.view.angle) * s.view.scale;
    return engine.pages.flatMap((pg, i) => {
      const bg = readBg(pg.y);
      if (bg?.kind !== "pdf") return [];
      const corners = [
        toScreen(s.view, pg.rect.x, pg.rect.y),
        toScreen(s.view, pg.rect.x + pg.rect.w, pg.rect.y + pg.rect.h),
        toScreen(s.view, pg.rect.x + pg.rect.w, pg.rect.y),
        toScreen(s.view, pg.rect.x, pg.rect.y + pg.rect.h),
      ];
      const xs = corners.map((p) => p[0]);
      const ys = corners.map((p) => p[1]);
      if (Math.max(...xs) < 0 || Math.min(...xs) > r.width || Math.max(...ys) < 0 || Math.min(...ys) > r.height) return [];
      const rotate = Number(pg.y.get("rotate")) || 0;
      const key = `${bg.asset}:${bg.index}:${rotate}`;
      const fields = fieldsFor(key, bg.asset, bg.index, rotate);
      if (!fields.length) return [];
      const [x, y] = toScreen(s.view, ...origin(pg.rect));
      return [{ i, id: String(pg.y.get("id")), fields, xf: `matrix(${c}, ${n}, ${-n}, ${c}, ${x + r.left}, ${y + r.top})` }];
    });
  });

  function value(i: number, f: Field): string | boolean | undefined {
    void rev;
    return fieldValue(doc, i, f.name) ?? f.value;
  }

  /** The pen writes over fields: its press goes to the canvas, not the input. */
  function penThrough(e: PointerEvent) {
    if (e.pointerType !== "pen" || s.tool === "text") return;
    e.preventDefault();
    engine.canvas.dispatchEvent(new PointerEvent("pointerdown", e));
  }

  const font = (f: Field) => `${Math.max(6, Math.min(f.rect[3] * 0.62, 16))}px`;
</script>

{#each shown as pg (pg.id)}
  <div class="forms" class:drawing={s.drawing} style:transform={pg.xf} role="group" aria-label="Form on page {pg.i + 1}">
    {#each pg.fields as f, k (k)}
      {@const v = value(pg.i, f)}
      {@const style = `left:${f.rect[0]}px;top:${f.rect[1]}px;width:${f.rect[2]}px;height:${f.rect[3]}px;font-size:${font(f)}`}
      {#if f.type === "text" && f.multiline}
        <textarea {style} aria-label={f.name} readonly={f.readOnly} value={typeof v === "string" ? v : ""} onpointerdown={penThrough} onchange={(e) => setField(doc, pg.i, f.name, e.currentTarget.value)}></textarea>
      {:else if f.type === "text"}
        <input {style} aria-label={f.name} readonly={f.readOnly} value={typeof v === "string" ? v : ""} onpointerdown={penThrough} onchange={(e) => setField(doc, pg.i, f.name, e.currentTarget.value)} />
      {:else if f.type === "checkbox"}
        <input {style} type="checkbox" aria-label={f.name} disabled={f.readOnly} checked={v === true} onpointerdown={penThrough} onchange={(e) => setField(doc, pg.i, f.name, e.currentTarget.checked)} />
      {:else if f.type === "radio"}
        <input {style} type="radio" name="{pg.id}:{f.name}" aria-label="{f.name}: {f.exportValue}" disabled={f.readOnly} checked={v === f.exportValue} onpointerdown={penThrough} onchange={() => setField(doc, pg.i, f.name, f.exportValue ?? "")} />
      {:else}
        <select {style} aria-label={f.name} disabled={f.readOnly} value={typeof v === "string" ? v : ""} onpointerdown={penThrough} onchange={(e) => setField(doc, pg.i, f.name, e.currentTarget.value)}>
          <option value=""></option>
          {#each f.options ?? [] as o (o)}<option value={o}>{o}</option>{/each}
        </select>
      {/if}
    {/each}
  </div>
{/each}

<style>
  .forms {
    position: fixed;
    left: 0;
    top: 0;
    z-index: 1;
    width: 0;
    height: 0;
    transform-origin: 0 0;
    pointer-events: none;
  }
  .forms > * {
    position: absolute;
    box-sizing: border-box;
    margin: 0;
    padding: 0 0.2em;
    border: 0;
    border-radius: 1px;
    background: rgb(var(--strata-rgb) / 0.08);
    color: #000;
    font-family: Helvetica, Arial, sans-serif;
    pointer-events: auto;
  }
  .forms.drawing > * {
    pointer-events: none;
  }
  .forms > :focus {
    outline: 1px solid var(--strata);
    background: rgb(var(--strata-rgb) / 0.04);
  }
  textarea {
    resize: none;
    line-height: 1.15;
  }
  input[type="checkbox"],
  input[type="radio"] {
    accent-color: var(--graphite);
  }
</style>
