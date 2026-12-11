<script lang="ts">
  import type { CollabStore, CollabTab } from "$lib/collab";
  import type { Perm } from "$lib/collab/keys";

  let { store, tab }: { store: CollabStore; tab: CollabTab } = $props();

  const PERMS: [Perm, string][] = [
    ["ink", "Ink"],
    ["text", "Text"],
    ["images", "Images"],
    ["pages", "Pages"],
    ["others", "Others' work"],
  ];
  const people = $derived(store.people(tab.id));
  let open = $state<string | null>(null);
  const person = $derived(people.find((p) => p.id === open));
  const member = $derived(tab.shareKeys.length > 0);

  function setRole(guest: string, role: "view" | "edit", perms: Set<Perm>) {
    void store.setGuest(tab, guest, role, [...perms]);
  }
  function toggle(guest: string, perms: Set<Perm>, p: Perm) {
    const next = new Set(perms);
    if (!next.delete(p)) next.add(p);
    setRole(guest, "edit", next);
  }
</script>

{#if people.length}
  <div class="bar" role="group" aria-label="People here">
    {#each people as p (p.id)}
      <button
        class="dot"
        style:--c={p.color}
        aria-label={`${p.name || "Guest"}${p.access.role === "member" ? "" : p.access.role === "view" ? ", can view" : ", can edit"}`}
        aria-expanded={open === p.id}
        title={p.name}
        onclick={() => (open = open === p.id ? null : p.id)}
      >
        {(p.name || "?").slice(0, 1).toUpperCase()}
      </button>
    {/each}
  </div>
  {#if person}
    <div class="menu" role="dialog" aria-label={person.name}>
      <p class="name">{person.name || "Guest"}</p>
      {#if person.access.role === "member"}
        <p class="hint">Has this note's sharing key</p>
      {:else if member && person.guest}
        {@const g = person.guest}
        {@const perms = person.access.perms}
        <div class="seg">
          <button aria-pressed={person.access.role === "view"} onclick={() => setRole(g, "view", perms)}>View</button>
          <button aria-pressed={person.access.role === "edit"} onclick={() => setRole(g, "edit", perms)}>Edit</button>
        </div>
        {#if person.access.role === "edit"}
          {#each PERMS as [p, label] (p)}
            <label><input type="checkbox" checked={perms.has(p)} onchange={() => toggle(g, perms, p)} /> {label}</label>
          {/each}
        {/if}
        <button class="danger" onclick={() => (void store.removeGuest(tab, g), (open = null))}>Remove</button>
      {:else}
        <p class="hint">{person.access.role === "view" ? "Can view" : "Can edit"}</p>
      {/if}
    </div>
  {/if}
{/if}

<style>
  .bar {
    display: flex;
    gap: 4px;
    padding: 4px;
    border: 1px solid var(--rule);
    border-radius: 24px;
    background: var(--film);
    backdrop-filter: blur(12px);
  }
  .dot {
    width: 44px;
    height: 44px;
    border: 2px solid var(--c);
    border-radius: 50%;
    background: var(--paper);
    color: var(--c);
    font: inherit;
    font-weight: 600;
  }
  .dot:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  .menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    min-width: 200px;
    padding: 12px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--paper);
    box-shadow: var(--shadow);
    z-index: 5;
  }
  .name {
    margin: 0 0 8px;
    font-weight: 600;
  }
  .hint {
    margin: 0;
    color: var(--slate);
    font-size: 13px;
  }
  .seg {
    display: flex;
    gap: 4px;
  }
  .menu button {
    min-height: 44px;
    padding: 0 14px;
    border: 1px solid var(--rule);
    border-radius: 10px;
    background: var(--film);
    color: var(--graphite);
    font: inherit;
  }
  .menu button[aria-pressed="true"] {
    border-color: var(--strata);
    color: var(--strata);
    font-weight: 600;
  }
  label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .danger {
    width: 100%;
    margin-top: 8px;
    color: var(--danger) !important;
  }
</style>
