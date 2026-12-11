<script lang="ts">
  import "@fontsource-variable/atkinson-hyperlegible-next";
  import { onMount } from "svelte";
  import Workspace from "$lib/Workspace.svelte";
  import { GuestStore, savedName, type GuestDeps } from "$lib/collab/guest.svelte";

  // The invite rides in the fragment, which browsers never send to a server.
  let token = $state("");
  let name = $state(savedName());
  let guest: GuestStore | null = $state(null);
  let deps: GuestDeps | null = null;

  onMount(async () => {
    token = location.hash.slice(1);
    const q = new URLSearchParams(location.search);
    if ((import.meta.env.DEV || import.meta.env.VITE_STRATA_FIXTURE === "1") && q.has("fixture")) {
      const { fixture } = await import("$lib/collab/fixture");
      const f = await fixture(q);
      if (f) ({ token, deps } = f);
    }
  });

  async function go() {
    const d = deps ?? { start: (await import("$lib/collab")).startSession, now: Date.now };
    const g = new GuestStore(d);
    await g.start(token, name.trim() || "Guest");
    guest = g;
  }
</script>

{#if guest}
  <Workspace {guest} />
{:else}
  <main>
    <h1>Join a shared note</h1>
    {#if !token}
      <p>This invite link isn't complete. Ask for the link again.</p>
    {:else}
      <label>
        Your name
        <input bind:value={name} maxlength="40" autocomplete="nickname" placeholder="Shown next to your cursor" />
      </label>
      <a class="button primary" href={`strata://join#${token}`}>Open in Strata</a>
      <button class="button" onclick={go}>Continue in browser</button>
    {/if}
  </main>
{/if}

<style>
  :global(body) {
    margin: 0;
    background: var(--paper, var(--paper));
    color: var(--graphite, var(--graphite));
    font-family: "Atkinson Hyperlegible Next Variable", system-ui, sans-serif;
    font-size: 15px;
  }
  main {
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: min(360px, calc(100vw - 32px));
    margin: 18vh auto 0;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 23px;
    font-weight: 600;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    color: var(--slate);
    font-size: 13px;
    font-weight: 600;
  }
  input {
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--rule);
    border-radius: 10px;
    background: var(--surface);
    color: inherit;
    font: inherit;
    font-size: 15px;
  }
  .button {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    border: 1px solid var(--rule);
    border-radius: 10px;
    background: var(--film);
    color: inherit;
    font: inherit;
    text-decoration: none;
    cursor: pointer;
  }
  .primary {
    border-color: var(--strata);
    background: var(--strata);
    color: var(--paper);
    font-weight: 600;
  }
  input:focus-visible,
  .button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
