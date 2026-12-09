<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { Editing, InkEngine } from "$lib/ink/engine";
  import type { View } from "$lib/ink/camera";
  import type { TextStyle } from "$lib/doc/items";
  import { editorTransform } from "$lib/items/editing";
  import { STICKY_PAD } from "$lib/items/builtins";
  import { FONT_FAMILIES, GENERIC, fontsReady } from "$lib/items/fonts";
  import { LINE_HEIGHT } from "$lib/items/textlayout";
  import TextStyleBar from "./TextStyleBar.svelte";

  let { engine, editing, view, color }: { engine: InkEngine; editing: Editing; view: View; color: string } = $props();

  // svelte-ignore state_referenced_locally
  let text = $state(editing.text);
  // svelte-ignore state_referenced_locally
  let style = $state<TextStyle>({ ...editing.style });
  let area: HTMLTextAreaElement;
  let height = $state(0);
  let done = false;
  const sticky = $derived(editing.kind === "sticky");
  const pad = $derived(sticky ? STICKY_PAD : 0);
  const origin = $derived(engine.pageOrigin(editing.page) ?? ([0, 0] as [number, number]));
  /** The box grows down as lines are added: its top edge stays put. */
  const box = $derived.by(() => {
    const b = editing.box;
    const h = Math.max(b.h, height);
    const r = (b.rot * Math.PI) / 180;
    const d = (h - b.h) / 2;
    return { ...b, h, x: b.x - d * Math.sin(r), y: b.y + d * Math.cos(r) };
  });
  // svelte-ignore state_referenced_locally
  const offset = engine.canvas.getBoundingClientRect();
  const transform = $derived(editorTransform(box, origin, view));
  /** Screen point above the box's top edge, for the style bar. */
  const barAt = $derived.by(() => {
    const m = transform.slice(7, -1).split(",").map(Number);
    const at = (u: number, v: number) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
    const pts = [at(0, 0), at(box.w, 0), at(0, box.h), at(box.w, box.h)];
    return { x: pts.reduce((a, p) => a + p[0], 0) / 4, y: Math.min(...pts.map((p) => p[1])) };
  });

  function grow() {
    if (!area) return;
    area.style.height = "0px";
    height = area.scrollHeight;
    area.style.height = `${height}px`;
  }

  function finish() {
    if (done) return;
    done = true;
    engine.endEdit(text, $state.snapshot(style));
  }

  onMount(() => {
    engine.onEditEnd = finish;
    fontsReady().then(grow);
    tick().then(() => {
      grow();
      area.focus();
      area.setSelectionRange(text.length, text.length);
    });
    return () => {
      if (engine.onEditEnd === finish) engine.onEditEnd = undefined;
    };
  });
</script>

<div class="editor" class:sticky style:left="{offset.left}px" style:top="{offset.top}px" style:transform style:width="{box.w}px" style:height="{box.h}px" style:--paper={editing.color ?? "transparent"}>
  <textarea
    bind:this={area}
    bind:value={text}
    aria-label={sticky ? "Sticky note text" : "Text box"}
    spellcheck="true"
    style:padding="{pad}px"
    style:font-family={`"${FONT_FAMILIES[style.font]}", ${GENERIC[style.font]}`}
    style:font-size="{style.size}px"
    style:line-height={LINE_HEIGHT}
    style:font-weight={style.bold ? 700 : 400}
    style:font-style={style.italic ? "italic" : "normal"}
    style:text-align={style.align}
    style:color={style.color}
    oninput={grow}
    onblur={finish}
    onkeydown={(e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish();
      }
      e.stopPropagation(); // typing never triggers the canvas shortcuts
    }}
  ></textarea>
</div>

<TextStyleBar bind:style {sticky} current={color} x={barAt.x + offset.left} y={barAt.y + offset.top} onchange={() => tick().then(grow)} />

<style>
  .editor {
    position: fixed;
    transform-origin: 0 0;
    z-index: 30;
    box-sizing: border-box;
    outline: 1.5px dashed var(--strata);
    outline-offset: 3px;
    background: var(--paper);
  }
  .sticky {
    outline-style: solid;
  }
  textarea {
    display: block;
    width: 100%;
    box-sizing: border-box;
    margin: 0;
    border: 0;
    background: transparent;
    resize: none;
    overflow: hidden;
    outline: none;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
