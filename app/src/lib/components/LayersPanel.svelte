<script lang="ts">
  import { tick } from "svelte";
  import type { InkEngine, EngineState } from "$lib/ink/engine";
  import { precise } from "./precise";

  let { engine, s, onclose }: { engine: InkEngine; s: EngineState; onclose: () => void } = $props();

  // Shown top layer first; the document stores them bottom first.
  const rows = $derived([...s.layers].reverse());
  const last = $derived(s.layers.length - 1);
  let renaming = $state<string | null>(null);
  let confirming = $state<{ id: string; n: number } | null>(null);
  let drag = $state<{ from: number; to: number } | null>(null);
  let list: HTMLUListElement;

  const doc = () => engine.doc;
  const set = (id: string, patch: Parameters<InkEngine["doc"]["setLayer"]>[2]) => doc().setLayer(s.page, id, patch);

  function add() {
    engine.set({ activeLayer: doc().addLayer(s.page, s.activeLayer) });
  }

  function remove(id: string) {
    const n = doc().layerStrokeCount(s.page, id);
    if (n && confirming?.id !== id) return void (confirming = { id, n });
    confirming = null;
    doc().deleteLayer(s.page, id);
  }

  async function rename(id: string) {
    renaming = id;
    await tick();
    list.querySelector<HTMLInputElement>("input.name")?.select();
  }
  function commitName(id: string, value: string) {
    const name = value.trim();
    if (renaming === id && name) set(id, { name });
    renaming = null;
  }

  // ---- drag the grip to reorder (display rows; array index = last - row) ----
  function grip(e: PointerEvent, row: number) {
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    drag = { from: row, to: row };
  }
  function gripMove(e: PointerEvent) {
    if (!drag) return;
    const items = [...list.children] as HTMLElement[];
    let to = items.length - 1;
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        to = i;
        break;
      }
    }
    drag.to = to;
  }
  function gripUp() {
    if (drag && drag.to !== drag.from) doc().moveLayer(s.page, last - drag.from, last - drag.to);
    drag = null;
  }

  $effect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onclose();
      else if (e.key === "F2" && !renaming) void rename(s.activeLayer);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
</script>

<!-- Non-modal like the brush picker: the page stays drawable and pen-down closes it. -->
<div class="panel" role="dialog" aria-label="Layers">
  <ul bind:this={list} onpointermove={gripMove} onpointerup={gripUp} onpointercancel={() => (drag = null)}>
    {#each rows as l, row (l.id)}
      <li
        class:active={l.id === s.activeLayer}
        class:hidden={l.hidden}
        class:dragging={drag?.from === row}
        class:drop-before={drag && drag.to === row && drag.to < drag.from}
        class:drop-after={drag && drag.to === row && drag.to > drag.from}
      >
        <button
          class="icon"
          aria-pressed={!l.hidden}
          aria-label={l.hidden ? `Show ${l.name}` : `Hide ${l.name}`}
          title={l.hidden ? "Show" : "Hide"}
          onclick={() => set(l.id, { hidden: !l.hidden })}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" />
            {#if l.hidden}<path d="M4 20 20 4" />{/if}
          </svg>
        </button>
        <button
          class="icon"
          aria-pressed={l.locked}
          aria-label={l.locked ? `Unlock ${l.name}` : `Lock ${l.name}`}
          title={l.locked ? "Unlock" : "Lock"}
          onclick={() => set(l.id, { locked: !l.locked })}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <rect x="5" y="11" width="14" height="9" rx="2" />
            <path d={l.locked ? "M8 11V8a4 4 0 0 1 8 0v3" : "M8 11V8a4 4 0 0 1 7.5-2"} />
          </svg>
        </button>

        <div class="body">
          {#if renaming === l.id}
            <input
              class="name"
              value={l.name}
              aria-label="Layer name"
              onkeydown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") commitName(l.id, e.currentTarget.value);
                else if (e.key === "Escape") renaming = null;
              }}
              onblur={(e) => commitName(l.id, e.currentTarget.value)}
            />
          {:else}
            <button
              class="pick"
              aria-current={l.id === s.activeLayer}
              title="Tap to draw on this layer, double-tap or F2 to rename"
              onclick={() => engine.set({ activeLayer: l.id })}
              ondblclick={() => rename(l.id)}
            >
              {l.name}
            </button>
          {/if}
          <label class="opacity">
            <input
              type="range"
              use:precise
              min="0"
              max="100"
              step="1"
              value={Math.round(l.opacity * 100)}
              aria-label="{l.name} opacity"
              onchange={(e) => set(l.id, { opacity: +e.currentTarget.value / 100 })}
            />
            <span>{Math.round(l.opacity * 100)}%</span>
          </label>
        </div>

        <span
          class="grip"
          role="button"
          tabindex="0"
          aria-label="Move {l.name}: drag, or use the up and down arrow keys"
          onpointerdown={(e) => grip(e, row)}
          onkeydown={(e) => {
            const to = row + (e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0);
            if (to === row || to < 0 || to > last) return;
            e.preventDefault();
            doc().moveLayer(s.page, last - row, last - to);
            tick().then(() => (list.children[to]?.querySelector(".grip") as HTMLElement | null)?.focus());
          }}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 9h14M5 15h14" /></svg>
        </span>

        {#if confirming?.id === l.id}
          <button class="confirm" onclick={() => remove(l.id)}>Delete {confirming.n} {confirming.n === 1 ? "stroke" : "strokes"}</button>
        {:else}
          <button
            class="icon"
            aria-label="Delete {l.name}"
            title={s.layers.length < 2 ? "A page keeps at least one layer" : "Delete layer"}
            disabled={s.layers.length < 2}
            onclick={() => remove(l.id)}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13" /></svg>
          </button>
        {/if}
      </li>
    {/each}
  </ul>

  <div class="actions">
    <button onclick={add}>Add layer</button>
  </div>
</div>

<style>
  .panel {
    position: fixed;
    left: var(--beside-left);
    right: var(--beside-right);
    top: var(--beside-top);
    bottom: var(--beside-bottom);
    translate: var(--beside-shift);
    width: 340px;
    max-height: var(--beside-max);
    box-sizing: border-box;
    padding: 10px;
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    gap: 8px;
    border-radius: 16px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    border: 0;
    background: transparent;
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    overflow-y: auto;
    display: grid;
    gap: 2px;
  }
  li {
    display: grid;
    grid-template-columns: 36px 36px 1fr 28px auto;
    align-items: center;
    gap: 2px;
    padding: 4px 4px 4px 2px;
    border-radius: 12px;
  }
  li.active {
    background: var(--surface);
    box-shadow: inset 0 0 0 2px var(--strata);
  }
  li.hidden .body {
    opacity: 0.5;
  }
  li.dragging {
    opacity: 0.4;
  }
  li.drop-before {
    box-shadow: inset 0 2px 0 var(--strata);
  }
  li.drop-after {
    box-shadow: inset 0 -2px 0 var(--strata);
  }
  .icon {
    width: 36px;
    height: 44px;
    display: grid;
    place-items: center;
    border-radius: 10px;
    color: var(--slate);
  }
  .icon[aria-pressed="true"] {
    color: inherit;
  }
  .body {
    min-width: 0;
    display: grid;
  }
  .pick,
  .name {
    min-height: 26px;
    padding: 0 6px;
    border-radius: 8px;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name {
    font: inherit;
    border: 1px solid var(--rule);
    background: var(--surface);
  }
  .opacity {
    display: grid;
    grid-template-columns: 1fr 3.5ch;
    align-items: center;
    gap: 6px;
    padding: 0 6px;
    font-size: 12px;
    color: var(--slate);
    font-variant-numeric: tabular-nums;
  }
  .opacity input {
    width: 100%;
    accent-color: var(--strata);
  }
  .opacity span {
    text-align: right;
  }
  .grip:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
    border-radius: 6px;
  }
  .grip {
    height: 44px;
    display: grid;
    place-items: center;
    color: var(--slate);
    cursor: grab;
    touch-action: none;
  }
  .confirm {
    min-height: 36px;
    padding: 0 10px;
    border-radius: 10px;
    background: var(--rule);
    white-space: nowrap;
  }

  .actions {
    display: flex;
    gap: 4px;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
  }
  .actions button {
    min-height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    background: var(--rule);
  }
</style>
