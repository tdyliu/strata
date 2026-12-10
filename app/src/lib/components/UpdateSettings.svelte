<script lang="ts">
  import { getVersion } from "@tauri-apps/api/app";
  import { ANDROID, type LibraryStore } from "$lib/doc/library.svelte";
  import { currentUpdates, type UpdatePrefs } from "$lib/updates.svelte";

  let { store }: { store: LibraryStore } = $props();
  const p = $derived(store.prefs.updates);
  const updates = $derived(currentUpdates());
  let version = $state("");
  getVersion().then((v) => (version = v)).catch(() => {});

  const set = <K extends keyof UpdatePrefs>(k: K, v: UpdatePrefs[K]) => store.setPref("updates", { ...store.prefs.updates, [k]: v });

  const status = $derived.by(() => {
    const s = updates?.state;
    switch (s?.kind) {
      case "checking":
        return "Checking…";
      case "available":
        return `Version ${s.info.version} is available.`;
      case "waiting-wifi":
        return `Version ${s.info.version} will download on Wi-Fi.`;
      case "downloading":
        return `Downloading version ${s.info.version}: ${s.pct}%`;
      case "ready":
        return ANDROID ? `Version ${s.info.version} is ready to install.` : `Version ${s.info.version} installs when you quit Strata.`;
      case "error":
        return `Couldn't update: ${s.message}`;
      default:
        return p.lastCheck ? "Strata is up to date." : "";
    }
  });

  function ago(t: number) {
    if (!t) return "never";
    const min = Math.round((Date.now() - t) / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    if (h < 24) return `${h} h ago`;
    return new Date(t).toLocaleDateString();
  }
</script>

<fieldset>
  <legend>Strata {version}</legend>
  <label><input type="radio" name="upd-mode" checked={p.mode === "auto"} onchange={() => set("mode", "auto")} />Download and install automatically</label>
  <label><input type="radio" name="upd-mode" checked={p.mode === "notify"} onchange={() => set("mode", "notify")} />Tell me when there's an update</label>
  <label><input type="radio" name="upd-mode" checked={p.mode === "off"} onchange={() => set("mode", "off")} />Don't check</label>
</fieldset>
<fieldset>
  <legend>Check for updates</legend>
  <label><input type="radio" name="upd-every" checked={p.every === "day"} onchange={() => set("every", "day")} />Daily</label>
  <label><input type="radio" name="upd-every" checked={p.every === "week"} onchange={() => set("every", "week")} />Weekly</label>
  <label><input type="radio" name="upd-every" checked={p.every === "month"} onchange={() => set("every", "month")} />Monthly</label>
</fieldset>
<fieldset>
  <legend>Channel</legend>
  <label><input type="radio" name="upd-channel" checked={p.channel === "stable"} onchange={() => set("channel", "stable")} />Stable</label>
  <label><input type="radio" name="upd-channel" checked={p.channel === "beta"} onchange={() => set("channel", "beta")} />Beta (new features sooner, rougher edges)</label>
  {#if ANDROID}
    <label><input type="checkbox" checked={p.mobileData} onchange={(e) => set("mobileData", e.currentTarget.checked)} />Download updates on mobile data</label>
  {/if}
</fieldset>
<fieldset>
  <button class="check" disabled={!updates || updates.state.kind === "checking" || updates.state.kind === "downloading"} onclick={() => updates?.checkNow()}>Check now</button>
  <p class="aside" role="status">{status}{status ? " " : ""}Last checked {ago(p.lastCheck)}.</p>
</fieldset>

<style>
  fieldset {
    margin: 0;
    padding: 4px 6px;
    border: 0;
    display: grid;
  }
  legend {
    font-size: 12px;
    color: var(--slate);
    padding: 0 0 2px;
  }
  label {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
  }
  input {
    accent-color: var(--strata);
    width: 18px;
    height: 18px;
    margin: 0;
  }
  .check {
    min-height: 44px;
    border: 0;
    border-radius: 8px;
    background: var(--rule);
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .check:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .aside {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--slate);
  }
</style>
