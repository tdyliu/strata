<script lang="ts">
  import { keepScroll } from "./scroll";
  import { onMount } from "svelte";
  import { bind, chordOf, conflicts, keysOf, listCommands, resetBindings } from "$lib/commands";

  let { onclose }: { onclose: () => void } = $props();

  let dialog: HTMLDialogElement;
  let version = $state(0); // bumps after every rebind so the caps re-read
  /** The command and key slot waiting for a chord; slot = keys.length adds one. */
  let capture = $state<{ id: string; slot: number } | null>(null);
  let note = $state<{ id: string; text: string } | null>(null);

  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const show = (chord: string) => (mac ? chord.replace("Ctrl", "⌘") : chord).replaceAll("+", " + ");
  const rows = $derived.by(() => {
    void version;
    return listCommands().map((c) => ({ ...c, bound: keysOf(c.id) }));
  });
  const label = (id: string) => listCommands().find((c) => c.id === id)?.label ?? id;

  function setKeys(id: string, keys: string[]) {
    bind(id, keys);
    version++;
  }

  function take(e: KeyboardEvent) {
    if (!capture) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === "Escape") return void (capture = null);
    const chord = chordOf(e);
    if (!chord) return; // a lone modifier: keep waiting
    const { id, slot } = capture;
    const taken = conflicts(chord, id);
    for (const other of taken) bind(other, keysOf(other).filter((k) => k !== chord));
    const cur = keysOf(id);
    const keys = slot < cur.length ? cur.map((k, i) => (i === slot ? chord : k)) : [...cur, chord];
    setKeys(id, keys.filter((k, i) => keys.indexOf(k) === i));
    note = taken.length ? { id, text: `Moved from ${taken.map(label).join(", ")}` } : null;
    capture = null;
  }

  onMount(() => {
    dialog.showModal();
    window.addEventListener("keydown", take, true);
    return () => window.removeEventListener("keydown", take, true);
  });
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="keys-title"
  oncancel={(e) => (capture ? e.preventDefault() : onclose())}
  onclick={(e) => e.target === dialog && onclose()}
>
  <h2 id="keys-title">Keyboard shortcuts</h2>
  <p class="hint">Select a key to change it, then press the new keys. Esc cancels.</p>
  <ul use:keepScroll={"shortcuts"}>
    {#each rows as c (c.id)}
      <li>
        <span class="name">{c.label}</span>
        <span class="caps">
          {#each c.bound as k, i (k)}
            <span class="cap-wrap">
              <button class="cap" class:listening={capture?.id === c.id && capture.slot === i} onclick={() => (capture = { id: c.id, slot: i })}>
                {capture?.id === c.id && capture.slot === i ? "Press keys…" : show(k)}
              </button>
              <button class="x" aria-label="Remove {show(k)} from {c.label}" onclick={() => setKeys(c.id, c.bound.filter((b) => b !== k))}>×</button>
            </span>
          {/each}
          <button
            class="cap add"
            class:listening={capture?.id === c.id && capture.slot === c.bound.length}
            aria-label="Add a key for {c.label}"
            onclick={() => (capture = { id: c.id, slot: c.bound.length })}
          >
            {capture?.id === c.id && capture.slot === c.bound.length ? "Press keys…" : "+"}
          </button>
        </span>
        {#if note?.id === c.id}<span class="note" role="status">{note.text}</span>{/if}
      </li>
    {/each}
  </ul>
  <div class="actions">
    <button
      onclick={() => {
        resetBindings();
        note = null;
        version++;
      }}>Reset all</button
    >
    <button class="primary" onclick={onclose}>Done</button>
  </div>
</dialog>

<style>
  dialog {
    width: min(520px, calc(var(--vw, 100vw) - 32px));
    max-height: calc(var(--vh, 100dvh) - 64px);
    padding: 20px;
    border: 1px solid var(--rule);
    border-radius: 16px;
    background: var(--paper);
    color: var(--graphite);
    box-shadow: var(--shadow);
  }
  dialog[open] {
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto;
  }
  dialog::backdrop {
    background: rgb(var(--shade-rgb) / 0.25);
  }
  h2 {
    margin: 0 0 4px;
    font-size: 19px;
    font-weight: 600;
  }
  .hint {
    margin: 0 0 12px;
    color: var(--slate);
    font-size: 14px;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    overflow-y: auto;
  }
  li {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 2px 12px;
    padding: 6px 0;
    border-bottom: 1px solid var(--rule);
  }
  .caps {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
  }
  .cap-wrap {
    display: inline-flex;
    align-items: center;
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    border: 0;
    background: transparent;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  .cap {
    min-width: 40px;
    min-height: 36px;
    padding: 0 10px;
    border-radius: 8px;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--rule), inset 0 -2px 0 var(--rule);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .cap.add {
    color: var(--slate);
    background: transparent;
  }
  .cap.listening {
    box-shadow: inset 0 0 0 2px var(--strata);
    color: var(--strata);
  }
  .x {
    width: 28px;
    height: 36px;
    color: var(--slate);
  }
  .note {
    grid-column: 1 / -1;
    font-size: 13px;
    color: var(--slate);
    text-align: right;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding-top: 12px;
  }
  .actions button {
    min-height: 44px;
    padding: 0 16px;
    border-radius: 10px;
    background: var(--rule);
  }
  .actions .primary {
    background: var(--strata);
    color: var(--on-strata);
  }
</style>
