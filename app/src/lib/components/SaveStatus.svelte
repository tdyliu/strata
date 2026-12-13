<script lang="ts">
  import { canSave, native } from "$lib/doc/io";
  import type { Tab, Tabs } from "$lib/doc/tabs.svelte";

  let { tabs, tab }: { tabs: Tabs; tab: Tab } = $props();
  let open = $state(false);

  /** Google Docs-style: one glanceable state per note. */
  const status = $derived.by(() => {
    if (tab.error) return { kind: "error", text: "Couldn't save" } as const;
    if (tab.saving || (canSave && tab.dirty && tab.autosave)) return { kind: "saving", text: "Saving…" } as const;
    if (!tab.path) return { kind: "none", text: tab.autosave ? "Not saved yet" : "Not saved yet. Autosave is off" } as const;
    if (tab.dirty) return { kind: "dirty", text: "Unsaved changes" } as const;
    const as = tab.kind === "pdf" ? " as a Strata PDF" : "";
    return { kind: "saved", text: tab.autosave ? `Saved${as}. Autosave is on` : `Saved${as}` } as const;
  });
</script>

<svelte:window
  onpointerdown={(e) => open && !(e.target as Element).closest?.(".status") && (open = false)}
  onkeydown={(e) => open && e.key === "Escape" && (open = false)}
/>

<div class="status">
  <button
    class="icon"
    data-state={status.kind}
    aria-label={status.text}
    aria-expanded={open}
    title={status.text}
    onclick={() => (open = !open)}
  >
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.1 4.75 4.75 0 0 0 7 18.5Z" />
      {#if status.kind === "saved"}
        <path d="m9.5 13.5 2 2 3.5-4" />
      {:else if status.kind === "saving"}
        <path class="spin" d="M14.5 13.5a2.5 2.5 0 1 1-1-2" />
      {:else if status.kind === "dirty"}
        <path d="M12 11v3 M12 16.3v.2" />
      {:else if status.kind === "error"}
        <path d="m10 11.5 4 4m0-4-4 4" />
      {:else}
        <path d="M4 4l16 16" />
      {/if}
    </svg>
  </button>
  {#if open}
    <div class="menu" role="dialog" aria-label="Save status">
      <p>{status.text}</p>
      {#if tab.error}<p class="note" role="alert">{tab.error}</p>{/if}
      {#if tab.notice}<p class="note">{tab.notice}</p>{/if}
      <label class="switch">
        <span>Autosave</span>
        <input
          type="checkbox"
          role="switch"
          checked={tab.autosave}
          disabled={!canSave}
          onchange={(e) => tabs.setAutosave(tab, e.currentTarget.checked)}
        />
      </label>
      {#if canSave && (tab.dirty || !tab.path)}
        <button onclick={() => ((open = false), tabs.save(tab))}>Save now</button>
      {/if}
      {#if canSave}
        <button onclick={() => ((open = false), tabs.save(tab, true))}>{native ? "Save a copy as…" : "Save a copy"}</button>
      {/if}
      <button onclick={() => ((open = false), (tabs.exportAsk = true))}>Export…</button>
    </div>
  {/if}
</div>

<style>
  .status {
    position: relative;
    flex: none;
  }
  .icon {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
    background: var(--film);
    backdrop-filter: blur(14px);
    color: var(--slate);
  }
  /* Saved is the normal state: it stays quiet. Only trouble takes colour. */
  .icon[data-state="error"] {
    color: var(--danger);
  }
  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .spin {
    transform-origin: 12px 13.5px;
    animation: spin 1s linear infinite;
  }
  @keyframes spin {
    to {
      rotate: 360deg;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spin {
      animation: none;
    }
  }
  .menu {
    position: absolute;
    top: 50px;
    left: 0;
    min-width: 220px;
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
    margin: 6px 10px;
    font-size: 12px;
    color: var(--slate);
  }
  .switch,
  .menu button {
    min-height: 44px;
    padding: 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border: 0;
    border-radius: 8px;
    background: none;
    text-align: left;
  }
  .switch input {
    width: 20px;
    height: 20px;
    accent-color: var(--strata);
  }
  .menu button:hover {
    background: var(--surface);
  }
  .menu p.note {
    max-width: 260px;
    color: var(--slate);
    font-size: 14px;
  }
</style>
