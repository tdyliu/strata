<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import type { InkEngine } from "$lib/ink/engine";
  import type { NoteDoc } from "$lib/doc/note";
  import type { Tab, Tabs } from "$lib/doc/tabs.svelte";
  import { freePath, listRevisions, revisionCopyName } from "$lib/doc/revisions";

  // Scrub through a note's saved revisions on the canvas; restore one or keep it as a new note.
  let {
    tabs,
    tab,
    engine,
    taken,
    onclose,
  }: { tabs: Tabs; tab: Tab; engine: InkEngine; /** A note already exists at this path. */ taken: (path: string) => boolean; onclose: () => void } =
    $props();

  // Re-created per tab ({#key} in +page), so it reads the note's revisions once.
  const revs = untrack(() => listRevisions(tab.files, tab.revisions));
  const now = revs.length; // the last stop on the timeline is the note as it is
  let at = $state(now);
  let preview: NoteDoc | null = null;
  let msg = $state("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Copies made since opening, which the library list doesn't show yet. */
  const saved = new Set<string>();

  const when = (ms: number) =>
    new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const label = $derived(at === now ? "Now" : `${when(revs[at].ms)}, from ${revs[at].device ?? "unknown device"}`);

  /** Shows revision `i` on the canvas (the live note for "now"). */
  function show(i: number) {
    const old = preview;
    preview = i === now ? null : tab.doc.atSnapshot(revs[i].snap);
    engine.load(preview ?? tab.doc, engine.view);
    old?.destroy();
  }

  function scrub(i: number) {
    at = i;
    msg = "";
    clearTimeout(timer);
    timer = setTimeout(() => show(i), 150); // rebuilding a big note per slider step would stutter
  }

  /** The doc for the chosen revision, built now if the debounce hasn't run yet. */
  function chosen(): NoteDoc | null {
    if (at === now) return null;
    clearTimeout(timer);
    if (!preview) show(at);
    return preview;
  }

  function close() {
    clearTimeout(timer);
    engine.load(tab.doc, engine.view);
    preview?.destroy();
    preview = null;
    onclose();
  }

  function restore() {
    const past = chosen();
    if (!past) return close();
    preview = null; // keep it alive past close()
    close();
    tab.doc.restoreFrom(past); // one undo step on the live note
    past.destroy();
  }

  async function saveCopy() {
    const past = chosen();
    if (!past || !tab.path) return;
    const cut = Math.max(tab.path.lastIndexOf("\\"), tab.path.lastIndexOf("/"));
    const path = freePath(tab.path.slice(0, cut + 1), revisionCopyName(tab.title, revs[at].ms), (p) => taken(p) || saved.has(p));
    const ok = await tabs.saveRevisionCopy(tab, past, path);
    msg = ok ? `Saved as “${path.slice(cut + 1, -".strata".length)}” next to this note.` : tab.error;
    if (ok) saved.add(path);
  }

  function onkey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }

  onDestroy(() => clearTimeout(timer));
</script>

<svelte:window onkeydown={onkey} />

<!-- Swallows pen and touch so the preview can't be drawn on. -->
<div class="shield" role="presentation"></div>

<div class="bar" role="dialog" aria-label="Revision history">
  <p class="when" aria-live="polite">{label}</p>
  <div class="track">
    <input
      type="range"
      aria-label="Revision"
      aria-valuetext={label}
      min="0"
      max={now}
      step="1"
      value={at}
      oninput={(e) => scrub(Number(e.currentTarget.value))}
    />
    <div class="ticks" aria-hidden="true">
      {#each { length: now + 1 } as _, i (i)}
        <span class:now={i === now} class:on={i === at} style:left="{now ? (i / now) * 100 : 100}%"></span>
      {/each}
    </div>
  </div>
  <div class="actions">
    <button class="quiet" onclick={close}>Close</button>
    <span class="msg" role="status">{msg}</span>
    <button disabled={at === now || !tab.path} title={tab.path ? "" : "Save the note first"} onclick={saveCopy}>Save as copy</button>
    <button class="primary" disabled={at === now} onclick={restore}>Restore</button>
  </div>
</div>

<style>
  .shield {
    position: fixed;
    inset: 0;
    z-index: 30;
    touch-action: none;
  }
  .bar {
    position: fixed;
    left: 50%;
    bottom: 0;
    z-index: 31;
    width: min(720px, 100vw);
    translate: -50% 0;
    box-sizing: border-box;
    padding: 14px 20px calc(14px + env(safe-area-inset-bottom));
    border-radius: 22px 22px 0 0;
    background: var(--film);
    backdrop-filter: blur(16px);
    box-shadow: 0 -1px 0 var(--rule);
    display: grid;
    gap: 10px;
  }
  .when {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .track {
    position: relative;
    padding-bottom: 12px;
  }
  input {
    width: 100%;
    height: 32px;
    margin: 0;
    accent-color: var(--strata);
  }
  .ticks {
    position: absolute;
    left: 9px;
    right: 9px;
    bottom: 0;
    height: 10px;
  }
  /* One mark per revision, like layers in a cut rock face; the note as it is now stands taller. */
  .ticks span {
    position: absolute;
    bottom: 0;
    width: 2px;
    height: 6px;
    translate: -1px 0;
    background: var(--slate);
  }
  .ticks .now {
    height: 10px;
  }
  .ticks .on {
    background: var(--strata);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .msg {
    flex: 1;
    font-size: 12px;
    color: var(--slate);
  }
  button {
    min-height: 44px;
    padding: 0 16px;
    border: 0;
    border-radius: 8px;
    background: var(--rule);
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  button.quiet {
    background: none;
  }
  button.primary {
    background: var(--strata);
    color: var(--paper);
    font-weight: 600;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
