<script lang="ts">
  import { ANDROID } from "$lib/doc/library.svelte";
  import type { Tabs } from "$lib/doc/tabs.svelte";
  import { currentUpdates } from "$lib/updates.svelte";

  // Quiet by design: nothing shows until there is an update to act on, and the chrome
  // around it already hides while the pen is down.
  let { tabs }: { tabs: Tabs } = $props();
  const updates = $derived(currentUpdates());
  let askAllow = $state(false);

  const view = $derived.by(() => {
    const s = updates?.state;
    if (!s) return null;
    if (s.kind === "available") return { text: `Update ${s.info.version}`, title: "Download the update" };
    if (s.kind === "waiting-wifi") return { text: "Waiting for Wi-Fi", title: "Download now on mobile data" };
    if (s.kind === "downloading") return { text: "", title: `Downloading update, ${s.pct}%`, pct: s.pct };
    if (s.kind === "ready") {
      if (ANDROID) return { text: askAllow ? "Allow installs, then tap again" : "Install update", title: `Install ${s.info.version}` };
      return { text: "Restart to update", title: `Restart into ${s.info.version}` };
    }
    return null;
  });

  async function act() {
    const s = updates?.state;
    if (!updates || !s) return;
    if (s.kind === "available" || s.kind === "waiting-wifi") return updates.download(true);
    if (s.kind !== "ready") return;
    if (ANDROID) {
      askAllow = await updates.install();
      return;
    }
    // Same as closing the window: every tab settles first, and Cancel keeps the app open.
    if (await tabs.closeAll()) await updates.install();
  }
</script>

{#if view}
  <button
    class="pill"
    class:ready={updates?.state.kind === "ready"}
    aria-label={view.title}
    title={view.title}
    disabled={updates?.state.kind === "downloading"}
    onclick={act}
  >
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      {#if view.pct !== undefined}
        <circle class="track" cx="12" cy="12" r="8.5" />
        <circle class="done" cx="12" cy="12" r="8.5" pathLength="100" stroke-dasharray="{view.pct} 100" />
      {:else}
        <path d="M12 4.5v10m-4-4 4 4 4-4M5.5 19.5h13" />
      {/if}
    </svg>
    {#if view.text}<span>{view.text}</span>{/if}
  </button>
{/if}

<style>
  .pill {
    flex: none;
    min-width: 44px;
    height: 44px;
    padding: 0 12px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 0;
    border-radius: 12px;
    background: var(--film);
    backdrop-filter: blur(14px);
    color: var(--slate);
    font: inherit;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }
  .pill:disabled {
    cursor: default;
  }
  .pill.ready {
    color: var(--strata);
    font-weight: 600;
  }
  .pill:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  path,
  circle {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .track {
    opacity: 0.25;
  }
  .done {
    color: var(--strata);
    transform: rotate(-90deg);
    transform-origin: 12px 12px;
    transition: stroke-dasharray 0.3s ease;
  }
  @media (prefers-reduced-motion: reduce) {
    .done {
      transition: none;
    }
  }
</style>
