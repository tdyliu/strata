<script lang="ts">
  import { canSync } from "$lib/doc/io";
  import { COLLAB_PREFS, DEFAULT_SIGNALING, loadCollabPrefs, saveCollabPrefs, type CollabPrefs } from "$lib/collab/settings";

  // Collaboration settings. Off loads none of the collaboration code, for weak devices.
  let p: CollabPrefs = $state(loadCollabPrefs());
  const save = () => {
    saveCollabPrefs($state.snapshot(p));
    window.dispatchEvent(new Event(COLLAB_PREFS));
  };
  const modes = [
    ["host", "Join and host shared notes"],
    ["join", "Join only (can't share notes from here)"],
    ["off", "Off (lightest on weak devices)"],
  ] as const;
</script>

<fieldset>
  <legend>Collaboration</legend>
  {#each modes as [v, label] (v)}
    <label class="check"><input type="radio" name="collab-mode" checked={p.mode === v} onchange={() => ((p.mode = v), save())} />{label}</label>
  {/each}
  {#if p.mode !== "off"}
    {#if canSync}
    <label class="check"><input type="checkbox" bind:checked={p.ownDevices} onchange={save} />Live editing between my devices</label>
    <p class="aside">A synced note open on two of your devices updates as you write. When off, this device stays offline for notes you haven't shared, and changes arrive when the note syncs.</p>
    {/if}
    <label class="check"><input type="checkbox" bind:checked={p.showCursors} onchange={save} />Show other people's cursors</label>
    {#if p.mode === "host"}
      <label class="field"
        >Most people in a note you host<input type="number" min="2" max="16" bind:value={p.maxPeople} onchange={() => ((p = { ...p, maxPeople: Math.min(16, Math.max(2, Math.round(p.maxPeople || 12))) }), save())} /></label
      >
    {/if}
    <label class="field">Signaling server<input placeholder={DEFAULT_SIGNALING} bind:value={p.signaling} onchange={save} /></label>
    <p class="aside">Leave empty to use the default. Only needed if you run your own (see server/ in the Strata repo).</p>
  {/if}
</fieldset>

<style>
  fieldset {
    margin: 0;
    padding: 4px 6px;
    border: 0;
    display: grid;
    gap: 4px;
  }
  legend {
    font-size: 12px;
    color: var(--slate);
    padding: 0 0 2px;
  }
  .field {
    display: grid;
    gap: 2px;
    font-size: 13px;
  }
  .field input {
    min-height: 40px;
    padding: 0 10px;
    border: 1px solid var(--rule);
    border-radius: 8px;
    background: var(--paper);
    font: inherit;
    font-size: 15px;
    color: inherit;
  }
  .field input:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 1px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
  }
  .check input {
    accent-color: var(--strata);
    width: 18px;
    height: 18px;
    margin: 0;
  }
  .aside {
    margin: 0;
    font-size: 12px;
    color: var(--slate);
  }
</style>
