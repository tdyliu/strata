<script lang="ts">
  import { fit } from "./fit";
  import NewNoteButton from "./NewNoteButton.svelte";
  import { canSave, titleFromPath } from "$lib/doc/io";
  import type { Tabs } from "$lib/doc/tabs.svelte";
  import SaveStatus from "./SaveStatus.svelte";
  import UpdatePill from "./UpdatePill.svelte";

  let { tabs, onhome }: { tabs: Tabs; onhome: () => void } = $props();

  let strip: HTMLElement;
  let showRecent = $state(false);
  /** Pointer-driven reorder: works for pen, touch and mouse alike (HTML drag-and-drop doesn't do touch). */
  let drag: { id: string; x0: number; moved: boolean } | null = null;

  function down(e: PointerEvent, id: string) {
    if (e.button !== 0) return;
    drag = { id, x0: e.clientX, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function move(e: PointerEvent) {
    if (!drag || (!drag.moved && Math.abs(e.clientX - drag.x0) < 8)) return;
    drag.moved = true;
    const from = tabs.list.findIndex((t) => t.id === drag!.id);
    const els = [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
    const to = els.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX < r.right;
    });
    if (to >= 0) tabs.move(from, to);
  }

  function up(id: string) {
    if (drag && !drag.moved) tabs.activate(id);
    drag = null;
  }
</script>

<svelte:window
  onpointerdown={(e) => showRecent && !(e.target as Element).closest?.(".open") && (showRecent = false)}
  onkeydown={(e) => showRecent && e.key === "Escape" && (showRecent = false)}
/>

<div class="bar" role="toolbar" aria-label="Notes">
  <button class="icon home" aria-label="Library" title="Library" onclick={onhome}>
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 6.5h16M4 12h16M4 17.5h16" /></svg>
  </button>
  <div class="tabs" role="tablist" aria-label="Open notes" bind:this={strip}>
    {#each tabs.list as t (t.id)}
      <div class="tab" data-tab aria-selected={t.id === tabs.activeId} role="tab" tabindex="-1">
        <button
          class="name"
          title={t.path ?? t.title}
          onpointerdown={(e) => down(e, t.id)}
          onpointermove={move}
          onpointerup={() => up(t.id)}
          onpointercancel={() => (drag = null)}
          onkeydown={(e) => (e.key === "Enter" || e.key === " ") && tabs.activate(t.id)}
          onauxclick={(e) => e.button === 1 && tabs.close(t)}
        >
          {t.title}
        </button>
        <button class="close" aria-label="Close {t.title}" title="Close (Ctrl+W)" onclick={() => tabs.close(t)}>
          {#if t.dirty}<span class="dot" aria-label="unsaved changes"></span>{/if}
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7" /></svg>
        </button>
      </div>
    {/each}
  </div>
  {#if tabs.active}<SaveStatus {tabs} tab={tabs.active} />{/if}
  <UpdatePill {tabs} />
  <NewNoteButton compact kind={tabs.newKind} onnew={(kind) => tabs.newNote(null, kind)} />
  {#if canSave}
    <div class="open">
      <button
        class="icon"
        aria-label="Open"
        aria-expanded={showRecent}
        title="Open (Ctrl+O)"
        onclick={() => (showRecent = !showRecent)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path d="M3.5 7.5v10a1.5 1.5 0 0 0 1.5 1.5h14a1.5 1.5 0 0 0 1.5-1.5V9a1.5 1.5 0 0 0-1.5-1.5h-7L10 5H5a1.5 1.5 0 0 0-1.5 1.5Z" />
        </svg>
      </button>
      {#if showRecent}
        <div class="menu" role="menu" use:fit>
          <button role="menuitem" onclick={() => ((showRecent = false), tabs.openWithDialog())}>Browse…</button>
          {#if tabs.recent.length}
            <p>Recent</p>
            {#each tabs.recent as path (path)}
              <button role="menuitem" title={path} onclick={() => ((showRecent = false), tabs.openPaths([path]))}>
                {titleFromPath(path)}
              </button>
            {/each}
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>

{#if tabs.active?.error}
  <p class="error" role="status">
    {tabs.active.error}
    <button aria-label="Dismiss" onclick={() => tabs.active && (tabs.active.error = "")}>×</button>
  </p>
{/if}

<style>
  /* One connected group: library, open notes, save state, new, open. */
  .bar {
    position: fixed;
    top: max(12px, env(safe-area-inset-top));
    left: max(12px, env(safe-area-inset-left));
    max-width: calc(var(--vw, 100vw) - 2 * max(12px, env(safe-area-inset-left)) - 280px); /* clear of the right group */
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 4px; /* as tall as the page button: 44 + hairlines */
    border-radius: 16px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
  }
  /* Children are plain controls inside the group, not tiles of their own. */
  .bar :global(.icon),
  .bar :global(.split .main),
  .bar :global(.split .arrow) {
    background: transparent;
    backdrop-filter: none;
    border-radius: 12px;
    transition: background-color var(--t-fast) var(--ease);
  }
  /* New and its options read as one control. */
  .bar :global(.split .arrow) {
    min-width: 28px;
  }
  .bar :global(.icon:hover),
  .bar :global(.split button:hover) {
    background: rgb(var(--shade-rgb) / 0.06);
  }
  .tabs {
    display: flex;
    gap: 2px;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 0 4px;
    border-inline: 1px solid var(--rule);
  }
  .tab {
    position: relative;
    display: flex;
    align-items: center;
    flex: none;
    max-width: 200px;
    border-radius: 12px;
    transition: background-color var(--t-fast) var(--ease);
  }
  .tab[aria-selected="true"] {
    background: var(--surface);
  }
  /* The ledge: the active note sits on a short strata line. */
  .tab[aria-selected="true"]::after {
    content: "";
    position: absolute;
    left: 14px;
    right: 32px;
    bottom: 3px;
    height: 2px;
    border-radius: 1px;
    background: var(--strata);
    animation: ledge-x var(--t-enter) var(--ease);
  }
  @keyframes ledge-x {
    from {
      scale: 0 1;
    }
  }
  .name {
    min-width: 0;
    min-height: 38px;
    padding: 0 4px 0 14px;
    border: 0;
    background: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    touch-action: none;
  }
  .tab[aria-selected="false"] .name {
    color: var(--slate);
  }
  .close {
    position: relative;
    width: 32px;
    height: 38px;
    display: grid;
    place-items: center;
    border: 0;
    background: none;
    color: var(--slate);
  }
  /* Unsaved: a dot sits where the close mark is; hovering or focusing reveals the mark. */
  .dot {
    position: absolute;
    inset: 0;
    margin: auto;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--strata);
  }
  .close:has(.dot) svg {
    opacity: 0;
  }
  .close:hover .dot,
  .close:focus-visible .dot {
    display: none;
  }
  .close:hover svg,
  .close:focus-visible svg {
    opacity: 1;
  }
  .icon {
    flex: none;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
  }
  .open {
    position: relative;
  }
  .menu {
    position: absolute;
    top: 52px;
    left: 0;
    min-width: 220px;
    max-width: 320px;
    padding: 6px;
    display: flex;
    flex-direction: column;
    border-radius: 12px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
  }
  .menu p {
    margin: 8px 10px 2px;
    font-size: 12px;
    color: var(--slate);
  }
  .menu button {
    min-height: 44px;
    padding: 0 10px;
    text-align: left;
    border: 0;
    border-radius: 8px;
    background: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .menu button:hover {
    background: var(--surface);
  }
  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
  }
  .error {
    position: fixed;
    top: 64px;
    left: 50%;
    translate: -50% 0;
    max-width: min(60ch, calc(var(--vw, 100vw) - 24px));
    margin: 0;
    padding: 6px 6px 6px 14px;
    display: flex;
    align-items: center;
    gap: 8px;
    border-radius: 12px;
    background: var(--graphite);
    color: var(--paper);
    font-size: 12px;
  }
  .error button {
    min-width: 32px;
    min-height: 32px;
    border: 0;
    background: none;
    color: inherit;
  }
</style>
