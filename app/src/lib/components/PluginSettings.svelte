<script lang="ts">
  // Installed plugins: turn on or off, remove, and add from a file or the bundled examples. A plugin is
  // always shown with what it may do before it is added.
  import { examples } from "$lib/plugins/examples";
  import { PERMISSIONS, PLUGIN_EXT, hasCode, readPackage, type PluginManifest, type PluginPackage } from "$lib/plugins/manifest";
  import { plugins } from "$lib/plugins/store.svelte";

  let picker: HTMLInputElement;
  let asking = $state.raw<PluginPackage | null>(null);
  let removing = $state("");
  let error = $state("");
  void plugins.load();

  const installed = (id: string) => plugins.list.find((p) => p.manifest.id === id);
  const more = $derived(examples.filter((e) => !plugins.list.some((p) => p.manifest.id === e.manifest.id) && asking !== e));

  async function attempt(fn: () => Promise<void>) {
    error = "";
    try {
      await fn();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  const pick = (file: File) => attempt(async () => void (asking = await readPackage(new Uint8Array(await file.arrayBuffer()))));
  const add = (pkg: PluginPackage) => attempt(async () => (await plugins.install(pkg), void (asking = null)));

  const count = (n: number, one: string, many = `${one}s`) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  /** "3 page templates, 1 command" */
  const adds = (m: PluginManifest) =>
    [
      ...count(m.templates.length, "page template"),
      ...count(m.palettes.length, "colour palette"),
      ...count(m.commands.length, "command"),
      ...m.exporters.map((e) => `export to .${e.ext}`),
      ...m.importers.map((i) => `open ${i.exts.map((x) => `.${x}`).join(", ")}`),
    ].join(", ");
</script>

{#snippet about(m: PluginManifest)}
  <p class="name">{m.name} <span>{m.version}{m.author ? `, by ${m.author}` : ""}</span></p>
  {#if m.description}<p class="aside">{m.description}</p>{/if}
  <p class="aside">Adds: {adds(m) || "nothing"}</p>
{/snippet}

<div class="plugins">
  {#if asking}
    {@const m = asking.manifest}
    {@const old = installed(m.id)}
    <section class="ask" aria-label="Add {m.name}">
      {@render about(m)}
      {#if hasCode(m)}
        <p>It can:</p>
        <ul>
          {#each m.permissions as p (p)}<li>{PERMISSIONS[p]}</li>{/each}
          {#if m.importers.length}<li>Read the files you import with it</li>{/if}
        </ul>
        <p class="aside">It can't use the internet, your files or other notes.</p>
      {:else}
        <p class="aside">It holds no code.</p>
      {/if}
      {#if old}<p class="aside">Replaces version {old.manifest.version}.</p>{/if}
      <div class="actions">
        <button onclick={() => (asking = null)}>Cancel</button>
        <button class="primary" onclick={() => add(asking!)}>{old ? "Replace" : "Add plugin"}</button>
      </div>
    </section>
  {:else}
    <button class="wide" onclick={() => picker.click()}>Add from a file…</button>
  {/if}
  <input
    bind:this={picker}
    type="file"
    hidden
    aria-label="Plugin file (.{PLUGIN_EXT})"
    onchange={(e) => {
      const f = e.currentTarget.files?.[0];
      e.currentTarget.value = "";
      if (f) void pick(f);
    }}
  />
  {#if error}<p class="error" role="alert">{error}</p>{/if}

  {#each plugins.list as p (p.manifest.id)}
    {@const m = p.manifest}
    <section aria-label={m.name}>
      <div class="head">
        <div>{@render about(m)}</div>
        <input type="checkbox" role="switch" aria-label="Use {m.name}" checked={p.on} onchange={(e) => attempt(() => plugins.setOn(m.id, e.currentTarget.checked))} />
      </div>
      <div class="actions">
        {#if removing === m.id}
          <button onclick={() => (removing = "")}>Keep</button>
          <button class="danger" onclick={() => attempt(() => plugins.remove(m.id))}>Remove for good</button>
        {:else}
          <button onclick={() => (removing = m.id)}>Remove</button>
        {/if}
      </div>
    </section>
  {/each}

  {#if more.length}
    <h3>Examples</h3>
    {#each more as e (e.manifest.id)}
      <section aria-label={e.manifest.name}>
        <div class="head">
          <div>{@render about(e.manifest)}</div>
          <button onclick={() => (asking = e)}>Add…</button>
        </div>
      </section>
    {/each}
  {/if}
  <p class="aside">Commands are in the Insert menu and can have keyboard shortcuts. Templates, palettes, import and export show up next to the built-in ones. Plugins stay on this device.</p>
</div>

<style>
  .plugins {
    display: grid;
    gap: 8px;
    padding: 4px 6px;
  }
  p {
    margin: 0;
    overflow-wrap: anywhere;
  }
  ul {
    margin: 0;
    padding-left: 20px;
  }
  h3 {
    margin: 8px 0 0;
    font-size: 13px;
    font-weight: 500;
  }
  section {
    display: grid;
    gap: 6px;
    padding: 10px 0;
    border-top: 1px solid var(--rule);
  }
  .ask {
    padding: 12px;
    border: 1px solid var(--strata);
    border-radius: 10px;
  }
  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .name {
    font-weight: 500;
  }
  .name span {
    font-weight: 400;
    font-size: 12px;
    color: var(--slate);
  }
  .aside {
    font-size: 12px;
    color: var(--slate);
  }
  .error {
    color: var(--danger, #c8412e);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  button {
    flex: none;
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 8px;
    background: var(--rule);
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .primary {
    background: var(--strata);
    color: var(--on-strata, #fff);
  }
  .danger {
    color: var(--danger, #c8412e);
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  input[role="switch"] {
    flex: none;
    width: 20px;
    height: 20px;
    margin: 10px;
    accent-color: var(--strata);
  }
</style>
