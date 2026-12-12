<script lang="ts">
  import { renderSVG } from "uqr";
  import type { CollabStore, CollabTab } from "$lib/collab";
  import type { Perm } from "$lib/collab/keys";

  let { store, tab, onclose }: { store: CollabStore; tab: CollabTab; onclose: () => void } = $props();

  const PERM_LABELS: [Perm, string][] = [
    ["ink", "Ink and handwriting"],
    ["text", "Text"],
    ["images", "Images and pasting"],
    ["pages", "Add and remove pages"],
    ["others", "Change others' work"],
  ];
  const EXPIRY: [string, number | null][] = [
    ["1 hour", 3600e3],
    ["1 day", 86400e3],
    ["1 week", 7 * 86400e3],
    ["Never", null],
  ];

  let dialog: HTMLDialogElement;
  let role = $state<"view" | "edit">("edit");
  let perms = $state<Record<Perm, boolean>>({ ink: true, text: true, images: true, pages: true, others: true });
  let expiry = $state(1);
  let save = $state(false);
  let made = $state<{ link: string; appLink: string; code: string } | null>(null);
  let busy = $state(false);
  let error = $state("");
  let copied = $state("");
  let confirmReset = $state(false);
  const links = $derived(store.links(tab));

  $effect(() => {
    dialog.showModal();
  });

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = what;
    } catch {
      copied = "";
    }
  }

  async function makeLink() {
    busy = true;
    error = "";
    try {
      const ms = EXPIRY[expiry][1];
      made = await store.share(tab, {
        role,
        perms: role === "edit" ? PERM_LABELS.map(([p]) => p).filter((p) => perms[p]) : [],
        expires: ms === null ? null : Date.now() + ms,
        save,
      });
      await copy(made.appLink, "link"); // opens Strata directly: no browser, no web page needed
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function reset() {
    if (!confirmReset) return void (confirmReset = true);
    confirmReset = false;
    busy = true;
    try {
      await store.resetSharing(tab);
      made = null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  const when = (ms: number | null) => (ms === null ? "never expires" : ms < Date.now() ? "expired" : `until ${new Date(ms).toLocaleString()}`);
</script>

<dialog bind:this={dialog} onclose={onclose} aria-labelledby="share-title">
  <h2 id="share-title">Share this note</h2>
  <p class="hint">People join live from the app or a browser. Nothing is stored on a server; they see the note while you have it open.</p>

  <fieldset>
    <legend>They can</legend>
    <div class="seg" role="radiogroup" aria-label="Role">
      <label><input type="radio" bind:group={role} value="view" /> View</label>
      <label><input type="radio" bind:group={role} value="edit" /> Edit</label>
    </div>
    {#if role === "edit"}
      {#each PERM_LABELS as [p, label] (p)}
        <label class="row"><input type="checkbox" bind:checked={perms[p]} /> {label}</label>
      {/each}
    {/if}
  </fieldset>

  <fieldset>
    <legend>Link works for</legend>
    <div class="seg">
      {#each EXPIRY as [label], i (label)}
        <label><input type="radio" bind:group={expiry} value={i} /> {label}</label>
      {/each}
    </div>
    <label class="row"><input type="checkbox" bind:checked={save} /> Guests may save a copy</label>
  </fieldset>

  <button class="primary" disabled={busy} onclick={makeLink}>{copied === "link" && made ? "Link copied" : "Copy link"}</button>
  {#if error}<p class="error" role="alert">{error}</p>{/if}

  {#if made}
    <div class="made">
      <div class="qr" aria-label="QR code of the link">{@html renderSVG(made.appLink, { border: 1 })}</div>
      <div>
        <p class="hint">On the other device, open the link, or paste it under Join in the library. It works while this note is open here.</p>
        <p class="code" aria-label="Invite code">{made.code.slice(0, 4)} {made.code.slice(4)}</p>
        <p class="hint">The code and the browser link need Strata's online service.</p>
        <button onclick={() => copy(made!.link, "web")}>{copied === "web" ? "Copied" : "Copy browser link"}</button>
      </div>
    </div>
  {/if}

  {#if links.length}
    <h3>Links</h3>
    <ul>
      {#each links as l (l.linkId)}
        <li>
          <span>{l.role === "edit" ? "Can edit" : "Can view"}, {when(l.expires)}</span>
          <button onclick={() => store.revoke(tab, l.linkId)}>Stop link</button>
        </li>
      {/each}
    </ul>
  {/if}

  <div class="foot">
    {#if tab.shareKeys.length}
      <button class="danger" disabled={busy} onclick={reset}>{confirmReset ? "Stop every link and guest?" : "Reset sharing"}</button>
    {/if}
    <button onclick={() => dialog.close()}>Done</button>
  </div>
</dialog>

<style>
  dialog {
    width: min(480px, calc(var(--vw, 100vw) - 32px));
    padding: 20px;
    border: 1px solid var(--rule);
    border-radius: 16px;
    background: var(--paper);
    color: var(--graphite);
    box-shadow: var(--shadow);
  }
  dialog::backdrop {
    background: rgb(var(--shade-rgb) / 0.25);
  }
  h2 {
    margin: 0 0 4px;
    font-size: 19px;
    font-weight: 600;
  }
  h3 {
    margin: 16px 0 4px;
    font-size: 15px;
    font-weight: 600;
  }
  .hint {
    margin: 0 0 12px;
    color: var(--slate);
    font-size: 13px;
  }
  fieldset {
    margin: 0 0 12px;
    padding: 0;
    border: 0;
  }
  legend {
    margin-bottom: 4px;
    color: var(--slate);
    font-size: 13px;
    font-weight: 600;
  }
  label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .seg {
    display: flex;
    flex-wrap: wrap;
    gap: 0 16px;
  }
  button {
    min-height: 44px;
    padding: 0 16px;
    border: 1px solid var(--rule);
    border-radius: 10px;
    background: var(--film);
    color: var(--graphite);
    font: inherit;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  .primary {
    width: 100%;
    border-color: var(--strata);
    background: var(--strata);
    color: var(--paper);
    font-weight: 600;
  }
  .danger {
    color: var(--danger);
  }
  .error {
    color: var(--danger);
  }
  .made {
    display: flex;
    gap: 16px;
    align-items: center;
    margin-top: 16px;
  }
  .qr {
    flex: 0 0 132px;
    width: 132px;
    height: 132px;
  }
  .qr :global(svg) {
    width: 100%;
    height: 100%;
  }
  .code {
    margin: 0 0 4px;
    font-size: 23px;
    font-weight: 600;
    letter-spacing: 0.08em;
    font-variant-numeric: tabular-nums;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .foot {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-top: 16px;
  }
</style>
