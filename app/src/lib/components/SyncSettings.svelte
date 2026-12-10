<script lang="ts">
  import { resetDeviceLabel } from "$lib/doc/manifest";
  import { syncStore, type SyncConfig } from "$lib/doc/sync.svelte";

  // WebDAV sync settings. The password goes to the system keychain; only "a password is saved" comes back.
  let cfg: SyncConfig = $state({ url: "", user: "", base: "/Strata", device: "", enabled: false });
  let password = $state("");
  let msg = $state("");
  let busy = $state(false);
  syncStore.getConfig().then((c) => (cfg = c)).catch(() => {});

  const ready = $derived(cfg.url.trim() !== "" && cfg.user.trim() !== "" && (password !== "" || !!cfg.hasPassword));

  async function run(what: "test" | "save") {
    busy = true;
    msg = what === "test" ? "Connecting…" : "";
    try {
      if (what === "test") {
        await syncStore.test(cfg, password);
        msg = "Connected. Strata can sync with this server.";
      } else {
        await syncStore.setConfig(cfg, password);
        if (password) cfg.hasPassword = true;
        password = "";
        resetDeviceLabel();
        msg = cfg.enabled ? "Saved. Syncing the folders you turn on." : "Saved. Sync is off.";
      }
    } catch (e) {
      msg = String(e);
    } finally {
      busy = false;
    }
  }
</script>

<fieldset>
  <legend>WebDAV server (Nextcloud, ownCloud, Synology, …)</legend>
  <label class="field">Server address<input type="url" placeholder="https://cloud.example.com/remote.php/dav/files/you" bind:value={cfg.url} /></label>
  <label class="field">User name<input autocomplete="username" bind:value={cfg.user} /></label>
  <label class="field"
    >App password<input
      type="password"
      autocomplete="new-password"
      placeholder={cfg.hasPassword ? "Saved — type to replace" : ""}
      bind:value={password}
    /></label
  >
  <label class="field">Folder on the server<input bind:value={cfg.base} /></label>
  <label class="field">This device's name<input bind:value={cfg.device} /></label>
  <p class="aside">Shown on revisions and conflict copies made here.</p>
  <label class="check"><input type="checkbox" bind:checked={cfg.enabled} />Sync with this server</label>
  <p class="aside">Then turn sync on for each folder from its menu in the library.</p>
  <div class="actions">
    <button disabled={busy || !ready} onclick={() => run("test")}>Test connection</button>
    <button disabled={busy || (cfg.enabled && !ready)} onclick={() => run("save")}>Save</button>
  </div>
  {#if msg}<p class="aside" role="status">{msg}</p>{/if}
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
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    gap: 8px;
  }
  .actions button {
    flex: 1;
    min-height: 44px;
    border: 0;
    border-radius: 8px;
    background: var(--rule);
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .actions button:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
