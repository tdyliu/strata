<script lang="ts">
  import { untrack } from "svelte";
  import { native } from "$lib/doc/io";
  import { resetDeviceLabel } from "$lib/doc/manifest";
  import { syncStore, type SyncConfig, type SyncService } from "$lib/doc/sync.svelte";

  // Sync settings. Passwords and sign-ins stay in the system keychain; only "one is saved" comes back.
  const CLOUD = {
    onedrive: { name: "OneDrive", company: "Microsoft", where: "Apps/Strata in your OneDrive" },
    gdrive: { name: "Google Drive", company: "Google", where: "the Strata folder in your Drive" },
  };
  let cfg: SyncConfig = $state({ service: native ? "webdav" : "onedrive", accounts: {}, url: "", user: "", base: "/Strata", device: "", enabled: false });
  let password = $state("");
  let msg = $state("");
  let busy = $state(false);
  let loaded = $state(false);
  syncStore.getConfig().then((c) => {
    cfg = c;
    // Back from the browser on a page opened anew: show the service being signed in to.
    if (syncStore.signing) cfg.service = syncStore.signing;
    loaded = true;
  }).catch(() => {});

  const waiting = $derived(syncStore.signing === cfg.service);
  const cloud = $derived(cfg.service === "webdav" ? null : CLOUD[cfg.service]);
  const account = $derived(cfg.accounts[cfg.service]);
  // A browser can't reach most WebDAV servers (they don't allow other sites), so the web app has OneDrive only.
  const services: SyncService[] = $derived([...((cfg.offered ?? []) as SyncService[]), ...(native ? ["webdav" as const] : [])]);

  const ready = $derived(cloud ? !!account : cfg.url.trim() !== "" && cfg.user.trim() !== "" && (password !== "" || !!cfg.hasPassword));

  // However the page got here, a finished sign-in shows once. Only its own fields change: the others
  // may hold unsaved edits.
  $effect(() => {
    const r = syncStore.signInResult;
    if (!r || !loaded) return;
    untrack(() => {
      syncStore.signInResult = null;
      if (r.config) {
        cfg.service = r.service;
        cfg.accounts = r.config.accounts;
        cfg.enabled = r.config.enabled;
        msg = "Signed in. Now turn sync on for each folder with the checkbox beside its name in the library.";
      } else if (cfg.service === r.service) msg = r.error ?? "";
    });
  });

  async function run(what: "test" | "save") {
    busy = true;
    msg = what === "test" ? "Connecting…" : "";
    try {
      if (what === "test") {
        await syncStore.test(cfg, password);
        msg = `Connected. Strata can sync with ${cloud?.name ?? "this server"}.`;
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

  function choose(s: SyncService) {
    if (syncStore.signing) void syncStore.cancelSignIn();
    cfg.service = s;
    msg = "";
  }

  async function signOut() {
    try {
      const c = await syncStore.signOut(cfg.service);
      cfg.accounts = c.accounts;
      cfg.enabled = c.enabled;
      msg = "Signed out. Your notes stay on this device and in your cloud storage.";
    } catch (e) {
      msg = String(e);
    }
  }
</script>

{#if services.length > 1}
  <fieldset class="services">
    <legend>Sync with</legend>
    {#each services as s (s)}
      <label
        ><input type="radio" name="sync-service" checked={cfg.service === s} onchange={() => choose(s)} />{s === "webdav"
          ? "WebDAV"
          : CLOUD[s].name}</label
      >
    {/each}
  </fieldset>
{/if}

<fieldset>
  {#if cloud}
    <legend>{cloud.name}</legend>
    {#if account}
      <p class="who">Signed in{account.label ? ` as ${account.label}` : ""}</p>
    {/if}
    <p class="aside">Notes go in {cloud.where}. Strata can't see your other files there.</p>
    {#if !native}
      <p class="aside">In a browser, notes sync while Strata is open, and Microsoft asks you to sign in again about once a day.</p>
    {/if}
    <div class="actions">
      {#if waiting}
        <button onclick={() => syncStore.cancelSignIn()}>Cancel sign-in</button>
      {:else if account}
        <button onclick={signOut}>Sign out</button>
      {:else}
        <button class="primary" onclick={() => { msg = ""; void syncStore.signIn(cfg.service); }}>Sign in with {cloud.company}</button>
      {/if}
    </div>
  {:else}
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
  {/if}
  {#if !cloud || account}
  <label class="field">This device's name<input bind:value={cfg.device} /></label>
  <p class="aside">Shown on revisions and conflict copies made here.</p>
  <label class="check"><input type="checkbox" bind:checked={cfg.enabled} />Sync with {cloud?.name ?? "this server"}</label>
  <p class="aside">Then turn sync on for each folder with the checkbox beside its name in the library.</p>
  <div class="actions">
    <button disabled={busy || !ready} onclick={() => run("test")}>Test connection</button>
    <button disabled={busy || (cfg.enabled && !ready)} onclick={() => run("save")}>Save</button>
  </div>
  {/if}
  {#if waiting}
    <p class="aside" role="status">Finish signing in in your browser, then come back here.</p>
  {:else if msg}<p class="aside" role="status">{msg}</p>{/if}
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
  .services {
    display: flex;
    flex-wrap: wrap;
    column-gap: 16px;
  }
  .services legend {
    width: 100%;
  }
  .services label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .services input {
    accent-color: var(--strata);
    width: 18px;
    height: 18px;
    margin: 0;
  }
  .who {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .actions button.primary {
    background: var(--strata);
    color: var(--paper);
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
    margin: 4px 0;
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
