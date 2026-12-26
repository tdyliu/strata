<script lang="ts">
  import { fit } from "./fit";
  import { PULL, pull } from "./pull";
  import { keepScroll } from "./scroll";
  import { cubicOut } from "svelte/easing";

  /** Opening a note: the shelf falls back and fades, as if the note came up to you. Closing: it settles back in. */
  function shelf(_: Element, { dir }: { dir: number }) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return { duration: 0 };
    return {
      duration: dir > 0 ? 220 : 260,
      easing: cubicOut,
      css: (t: number) => `opacity:${t};transform:scale(${1 + (1 - t) * 0.04 * dir})`,
    };
  }
  import { canSave, canSync, web, type LibFolder, type LibNote } from "$lib/doc/io";
  /** Web app opened in a browser tab, not from the Home Screen or as an installed app. */
  const installed = typeof window !== "undefined" && (matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);
  let hideInstall = $state(typeof localStorage !== "undefined" && localStorage.getItem("strata.installHint") === "hidden");
  import { uiZoom } from "./zoom";
  import Settings from "./Settings.svelte";
  import NewNoteButton from "./NewNoteButton.svelte";
  import SyncBadge from "./SyncBadge.svelte";
  import { folderStatus, syncStore } from "$lib/doc/sync.svelte";
  import { FOLDER_COLORS, type LibraryStore } from "$lib/doc/library.svelte";
  import type { Tabs } from "$lib/doc/tabs.svelte";
  import type { Sort } from "$lib/doc/arrange";
  import AskDialog, { type Ask } from "./AskDialog.svelte";
  import TemplateCards from "./TemplateCards.svelte";
  import UpdatePill from "./UpdatePill.svelte";

  let {
    store,
    tabs,
    onopen,
    onnew,
    onback,
    onshortcuts,
    onjoin,
  }: {
    store: LibraryStore;
    tabs: Tabs;
    onopen: (paths: string[]) => void;
    /** A new note in the given folder. */
    onnew: (folder: string, kind?: "pages" | "canvas") => void;
    /** Back to the open notes; absent when none are open. */
    onback?: () => void;
    onshortcuts?: () => void;
    /** Opens the Join box (absent in the browser guest page). */
    onjoin?: () => void;
  } = $props();

  type Menu = { x: number; y: number; note?: LibNote; folder?: LibFolder };
  let menu: Menu | null = $state(null);
  /** Folder whose default template is being chosen. */
  let tplFolder: LibFolder | null = $state(null);
  let ask: Ask | null = $state(null);
  let picking: string[] | null = $state(null); // paths being moved
  let selecting = $state(false);
  let selected: string[] = $state([]);
  let showMore = $state(false);
  let showSort = $state(false);

  /** How far the list is pulled down, in px. */
  let pulled = $state(0);
  /** Looks for changes from other devices, then rereads the notes folder. */
  async function refresh() {
    const error = await syncStore.refresh();
    await store.refresh();
    if (error) store.error = `Couldn't sync: ${error}`;
  }
  const fail = (e: unknown) => (store.error = String(e));

  const SORTS: [Sort, string][] = [
    ["modified", "Last edited"],
    ["created", "Created"],
    ["name", "Name"],
  ];

  function question(q: Omit<Ask, "resolve">): Promise<string | null> {
    return new Promise((resolve) => (ask = { ...q, resolve: (a) => ((ask = null), resolve(a)) }));
  }

  const when = (ms: number) => {
    const d = new Date(ms);
    const today = new Date().toDateString() === d.toDateString();
    return today
      ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
      : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  };

  function openMenu(e: MouseEvent, target: Omit<Menu, "x" | "y">) {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const fromButton = e.type === "click";
    menu = {
      x: Math.min(fromButton ? r.right - 200 * uiZoom() : e.clientX, innerWidth - 216 * uiZoom()),
      y: Math.min(fromButton ? r.bottom + 4 : e.clientY, innerHeight - 300 * uiZoom()),
      ...target,
    };
  }

  /** Long press on touch opens the item menu, as right-click does with a mouse. */
  /** Hold a card: a menu. Hold and move (or drag with a mouse): carry it onto a folder, a crumb or the back button. */
  function press(node: HTMLElement, target: () => Omit<Menu, "x" | "y">) {
    let timer = 0, held = false, sx = 0, sy = 0, id = -1;
    const end = () => {
      clearTimeout(timer);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
    };
    const cancel = () => {
      end();
      held = false;
      drag = null;
    };
    const down = (e: PointerEvent) => {
      if (e.button > 0) return;
      held = false;
      [sx, sy, id] = [e.clientX, e.clientY, e.pointerId];
      if (e.pointerType !== "mouse")
        timer = window.setTimeout(() => {
          held = true;
          const r = node.getBoundingClientRect();
          const z = uiZoom();
          menu = { x: Math.min(r.left + 24 * z, innerWidth - 216 * z), y: Math.min(r.top + 24 * z, innerHeight - 300 * z), ...target() };
          suppressClick = true;
        }, 450);
      addEventListener("pointermove", move);
      addEventListener("pointerup", up);
      addEventListener("pointercancel", cancel);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      if (!drag) {
        if (Math.hypot(e.clientX - sx, e.clientY - sy) < 8) return;
        if (!held && e.pointerType !== "mouse") return end(); // a scroll, not a drag
        const t = target();
        const path = t.note?.path ?? t.folder?.path;
        if (!path) return end();
        const paths = selecting && selected.includes(path) ? [...selected] : [path];
        menu = null;
        suppressClick = true;
        drag = { paths, label: paths.length > 1 ? `${paths.length} notes` : (t.note?.title ?? t.folder?.name ?? ""), x: 0, y: 0, over: null };
      }
      const z = uiZoom();
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-drop]");
      const over = el?.dataset.drop ?? null;
      drag = { ...drag, x: e.clientX / z, y: e.clientY / z, over: over !== null && !drag.paths.includes(over) ? over : null };
    };
    const up = () => {
      const d = drag;
      cancel();
      if (d?.over != null) void moveTo(d.over, d.paths);
    };
    // Once held, a moving finger carries the card instead of scrolling the page.
    const noScroll = (e: TouchEvent) => held && e.cancelable && e.preventDefault();
    node.addEventListener("pointerdown", down);
    node.addEventListener("touchmove", noScroll, { passive: false });
    return {
      destroy: () => {
        end();
        node.removeEventListener("pointerdown", down);
        node.removeEventListener("touchmove", noScroll);
      },
    };
  }
  let drag: { paths: string[]; label: string; x: number; y: number; over: string | null } | null = $state(null);
  let suppressClick = false;

  function activate(e: MouseEvent, n: LibNote) {
    if (suppressClick) return void (suppressClick = false);
    if (selecting || e.ctrlKey || e.metaKey) {
      selecting = true;
      toggle(n.path);
      return;
    }
    if (n.error) return;
    onopen([n.path]);
  }

  function toggle(path: string) {
    selected = selected.includes(path) ? selected.filter((p) => p !== path) : [...selected, path];
  }

  function endSelect() {
    selecting = false;
    selected = [];
  }

  async function newFolder() {
    const name = await question({ title: "New folder", label: "Folder name", value: "", confirm: "Create folder" });
    if (name) await store.mkdir(name);
  }

  async function rename(path: string, current: string, isNote: boolean) {
    menu = null;
    const name = await question({ title: isNote ? "Rename note" : "Rename folder", label: "Name", value: current, confirm: "Rename" });
    if (!name || name === current) return;
    const to = await store.rename(path, name);
    if (to) tabs.retarget([[path, to]], isNote ? name : undefined);
  }

  async function editTags(n: LibNote) {
    menu = null;
    const v = await question({
      title: `Tags for “${n.title}”`,
      body: "Separate tags with commas.",
      label: "Tags",
      value: (n.tags ?? []).join(", "),
      confirm: "Save tags",
    });
    if (v !== null) await store.setTags(n, v.split(","));
  }

  async function remove(paths: string[], what: string) {
    menu = null;
    const ok = await question({
      title: `Delete ${what}?`,
      body: "It moves to the bin, where you can restore it for 30 days.",
      confirm: "Move to bin",
      danger: true,
    });
    if (ok === null) return;
    tabs.closeDeleted(paths);
    await store.trash(paths);
    endSelect();
  }

  async function moveTo(dest: string, paths = picking ?? []) {
    picking = null;
    tabs.retarget(await store.move(paths, dest));
    endSelect();
  }

  /** Folders as an indented tree, for the move picker. A folder can't move into itself. */
  const tree = $derived.by(() => {
    const out: { f: LibFolder; depth: number }[] = [];
    const walk = (parent: string, depth: number) => {
      for (const f of (store.data?.folders ?? []).filter((x) => x.parent === parent)) {
        if (picking?.includes(f.path)) continue;
        out.push({ f, depth });
        walk(f.path, depth + 1);
      }
    };
    walk(store.data?.root ?? "", 1);
    return out;
  });

  const heading = $derived(
    store.place === "recent" ? "Recent" : store.place === "bin" ? "Bin" : store.crumbs.at(-1)?.name ?? "Notes",
  );
  const shown = $derived(store.notes);
  const searching = $derived(!!store.query || !!store.tag);
</script>

<svelte:window
  onpointerdown={(e) => {
    const t = e.target as Element;
    if (menu && !t.closest(".menu")) menu = null;
    if ((showMore || showSort) && !t.closest(".more")) showMore = showSort = false;
  }}
  onkeydown={(e) => {
    if (e.key !== "Escape" || ask) return;
    if (menu || showMore || showSort || picking) e.preventDefault();
    menu = null;
    showMore = showSort = false;
    picking = null;
  }}
/>

<section class="library" aria-label="Library" in:shelf|global={{ dir: -1 }} out:shelf|global={{ dir: 1 }}>
  <header class="top">
    {#if onback}
      <button class="icon" aria-label="Back to open notes" title="Back to open notes" onclick={onback}>
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M15 5 8 12l7 7" /></svg>
      </button>
    {/if}
    <nav class="places" aria-label="Places">
      <button aria-pressed={store.place === "folder"} onclick={() => store.open("folder")}>Notes</button>
      <button aria-pressed={store.place === "recent"} onclick={() => store.open("recent")}>Recent</button>
      <button aria-pressed={store.place === "bin"} onclick={() => store.open("bin")}>Bin</button>
    </nav>
    <label class="search">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm4.6-1.9L20 20" /></svg>
      <input type="search" placeholder="Search titles and tags" bind:value={store.query} aria-label="Search notes" />
    </label>
    <UpdatePill {tabs} />
    <div class="more">
      <button class="icon" aria-label="Sort and view" title="Sort and view" aria-expanded={showSort} onclick={() => ((showSort = !showSort), (showMore = false))}>
        <!-- lines shortening down a column, with a downward arrow: "ordered by" -->
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 6h10M4 12h7M4 18h4M18 5v14m-3-3 3 3 3-3" /></svg>
      </button>
      {#if showSort}
        <div class="menu wide" role="group" aria-label="Sort and view" use:fit>
          <fieldset>
            <legend>Sort by</legend>
            {#each SORTS as [id, label] (id)}
              <label><input type="radio" name="sort" checked={store.prefs.sort === id} onchange={() => store.setPref("sort", id)} />{label}</label>
            {/each}
          </fieldset>
          <fieldset>
            <legend>Show as</legend>
            <label><input type="radio" name="view" checked={store.prefs.view === "grid"} onchange={() => store.setPref("view", "grid")} />Pages</label>
            <label><input type="radio" name="view" checked={store.prefs.view === "list"} onchange={() => store.setPref("view", "list")} />List</label>
          </fieldset>
        </div>
      {/if}
    </div>
    <div class="more">
      <button class="icon" aria-label="Library options" aria-expanded={showMore} onclick={() => ((showMore = !showMore), (showSort = false))}>
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
      </button>
      {#if showMore}
        <div class="menu wide" role="group" aria-label="Library options" use:fit use:keepScroll={"settings"}>
          <Settings {store} onshortcuts={onshortcuts && (() => ((showMore = false), onshortcuts!()))} onwelcome={() => ((showMore = false), store.setPref("welcomed", false))} />
        </div>
      {/if}
    </div>
  </header>

  <div
    class="body"
    use:keepScroll={`library:${store.place}:${store.here}`}
    use:pull={{ onmove: (px) => (pulled = px), onpull: () => void refresh(), busy: () => !canSync || store.place === "bin" || !!drag || !!menu || syncStore.refreshing }}
  >
    {#if pulled || (syncStore.refreshing && store.place !== "bin")}
      <p class="pulled" class:live={pulled > 0} role="status" style:height="{pulled || 40}px">
        {syncStore.refreshing ? "Syncing…" : pulled >= PULL ? "Let go to sync" : "Pull down to sync"}
      </p>
    {/if}
    {#if web && !installed && !hideInstall}
      <p class="install" role="note">
        <span>Add Strata to your Home Screen (Share, then Add to Home Screen) or install it from the address bar. Safari can clear notes kept in an ordinary tab after a week away; an installed app keeps them.</span>
        <button class="quiet" onclick={() => (localStorage.setItem("strata.installHint", "hidden"), (hideInstall = true))}>Hide</button>
      </p>
    {/if}
    {#if !canSave}
      <p class="empty">This browser can't keep notes. Use a current Safari, Chrome, Edge or Firefox, or the installed app.</p>
    {:else if store.place === "bin"}
      <div class="head">
        <h1>Bin</h1>
        {#if store.bin.length}
          <button
            class="quiet"
            onclick={async () => {
              const ok = await question({ title: "Empty the bin?", body: "Everything in the bin is deleted for good. This can't be undone.", confirm: "Empty bin", danger: true });
              if (ok !== null) await store.purge(store.bin.map((b) => b.id));
            }}>Empty bin</button
          >
        {/if}
      </div>
      <p class="hint">Deleted notes and folders stay here for 30 days.</p>
      {#if !store.bin.length}
        <p class="empty">The bin is empty.</p>
      {:else}
        <ul class="rows">
          {#each store.bin as b (b.id)}
            <li class="row">
              <span class="name">{b.name.replace(/\.strata$/i, "")}</span>
              <span class="meta">{b.isDir ? "Folder" : "Note"} from {b.original.split("/").slice(0, -1).join(" / ") || "Notes"}, deleted {when(b.deleted)}</span>
              <button class="quiet" onclick={() => store.restore([b.id])}>Restore</button>
              <button
                class="quiet"
                onclick={async () => {
                  const ok = await question({ title: `Delete “${b.name.replace(/\.strata$/i, "")}” for good?`, body: "This can't be undone.", confirm: "Delete for good", danger: true });
                  if (ok !== null) await store.purge([b.id]);
                }}>Delete for good</button
              >
            </li>
          {/each}
        </ul>
      {/if}
    {:else}
      <div class="head">
        {#if store.place === "folder" && !searching && store.crumbs.length > 1}
          <nav class="crumbs" aria-label="Folder path">
            {#each store.crumbs.slice(0, -1) as c (c.path)}
              <button data-drop={c.path} class:over={drag?.over === c.path} onclick={() => (store.folder = c.path === store.data?.root ? "" : c.path)}>{c.name}</button>
              <span aria-hidden="true">/</span>
            {/each}
          </nav>
        {/if}
        {#if store.place === "folder" && !searching && store.crumbs.length > 1}
          {@const up = store.crumbs.at(-2)!}
          <button
            class="icon up"
            data-drop={up.path}
            class:over={drag?.over === up.path}
            aria-label="Back to {up.name}"
            title="Back to {up.name}"
            onclick={() => (store.folder = up.path === store.data?.root ? "" : up.path)}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
        {/if}
        <h1>{searching ? "Search results" : heading}</h1>
        {#if canSync && syncStore.scope.enabled && store.place === "folder" && !searching}
          <label class="folder-sync" title="Notes in this folder stay in step with your other devices. Subfolders have their own switch.">
            <input
              type="checkbox"
              checked={syncStore.scope.folders.includes(store.here)}
              onchange={(e) => void syncStore.setFolder(store.here, e.currentTarget.checked).catch(fail)}
            />Sync this folder</label
          >
        {/if}
        <div class="actions">
          {#if store.place === "folder" && !searching}
            <button class="icon" aria-label="New folder" title="New folder" onclick={newFolder}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z M12 11v5M9.5 13.5h5" /></svg>
            </button>
          {/if}
          {#if selecting}
            <button class="quiet" onclick={endSelect}>Done</button>
          {:else}
            {#if syncStore.scope.enabled}
              <button class="icon" aria-label="Sync now" title="Sync now" disabled={syncStore.refreshing} onclick={refresh}>
                <svg class:turning={syncStore.refreshing} viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"
                  ><path d="M19.5 12a7.5 7.5 0 0 1-13.4 4.6M4.5 12a7.5 7.5 0 0 1 13.4-4.6M18.5 3.5v4h-4M5.5 20.5v-4h4" /></svg
                >
              </button>
            {/if}
            <button class="icon" aria-label="Select" title="Select notes" onclick={() => (selecting = true)}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4.5 6.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2Z M8.5 12l2.5 2.5 4.5-5" /></svg>
            </button>
          {/if}
          <NewNoteButton
            kind={store.prefs.newKind}
            onnew={(kind) => onnew(store.place === "folder" ? store.here : store.data?.root ?? "", kind)}
            extras={[
              ...(canSave ? [["Import…", "PDFs, pictures or notes from elsewhere", () => void tabs.openWithDialog()] as [string, string, () => void]] : []),
              ...(onjoin ? [["Join a shared note…", "With a link or an 8-letter code", onjoin] as [string, string, () => void]] : []),
            ]}
          />
        </div>
      </div>

      {#if store.tags.length}
        <div class="tags" role="group" aria-label="Filter by tag">
          {#each store.tags as t (t)}
            <button class="chip" aria-pressed={store.tag === t} onclick={() => (store.tag = store.tag === t ? "" : t)}>#{t}</button>
          {/each}
        </div>
      {/if}

      {#if store.error}
        <p class="error" role="alert">{store.error} <button class="quiet" onclick={() => (store.error = "")}>Dismiss</button></p>
      {/if}

      {#if store.subfolders.length}
        <ul class="folders" aria-label="Folders">
          {#each store.subfolders as f (f.path)}
            <li>
              <button
                class="folder"
                data-drop={f.path}
                class:over={drag?.over === f.path}
                style:--tag={f.color ?? "var(--rule)"}
                onclick={() => (store.folder = f.path)}
                oncontextmenu={(e) => openMenu(e, { folder: f })}
                use:press={() => ({ folder: f })}
              >
                <span class="name">{f.name}</span>
                <span class="meta"
                  >{store.folderNoteCount(f.path) ? `${store.folderNoteCount(f.path)} ${store.folderNoteCount(f.path) === 1 ? "note" : "notes"}` : "Empty"}
                  {#if syncStore.scope.folders.includes(f.path)}<SyncBadge status={folderStatus(syncStore.status, f.path) ?? { state: "queued" }} />{/if}</span
                >
              </button>
              <button class="kebab" aria-label="Options for {f.name}" onclick={(e) => openMenu(e, { folder: f })}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 5h.01M12 12h.01M12 19h.01" /></svg>
              </button>
            </li>
          {/each}
        </ul>
      {/if}

      {#if !shown.length}
        <p class="empty">
          {#if searching}No notes match.{:else if store.place === "recent"}Notes you edit show up here.{:else}No notes here yet. Start one with New note.{/if}
        </p>
      {:else}
        <ul class={store.prefs.view === "grid" ? "cards" : "rows"} aria-label="Notes">
          {#each shown as n, i (n.path)}
            <li class:row={store.prefs.view === "list"} class:picked={selected.includes(n.path)} style:--i={i}>
              <button
                class="note"
                aria-pressed={selecting ? selected.includes(n.path) : undefined}
                onclick={(e) => activate(e, n)}
                oncontextmenu={(e) => openMenu(e, { note: n })}
                use:press={() => ({ note: n })}
              >
                {#if store.prefs.view === "grid"}
                  <span class="sheet" data-layers={Math.min(n.pages - 1, 3)}>
                    {#if store.thumbs[n.path]}
                      <img src={store.thumbs[n.path]} alt="" draggable="false" />
                    {:else if n.error}
                      <span class="broken">Can't read this file</span>
                    {/if}
                  </span>
                {/if}
                <span class="name">
                  {#if n.pinned}<svg class="pin" viewBox="0 0 24 24" width="14" height="14" aria-label="Pinned"><path d="M9 4h6l-1 5 3 3H7l3-3-1-5Zm3 8v8" /></svg>{/if}
                  {n.title}
                  {#if syncStore.status[n.path]}<SyncBadge status={syncStore.status[n.path]} />{/if}
                </span>
                <span class="meta">
                  {when(store.prefs.sort === "created" ? n.created : n.modified)}{#if n.pages > 1}, {n.pages} pages{/if}{#if searching && n.folder !== store.data?.root},
                    in {store.data?.folders.find((f) => f.path === n.folder)?.name}{/if}
                </span>
              </button>
              {#if !selecting}
                <button class="kebab" aria-label="Options for {n.title}" onclick={(e) => openMenu(e, { note: n })}>
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 5h.01M12 12h.01M12 19h.01" /></svg>
                </button>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  </div>

  {#if selecting}
    <div class="selbar" role="toolbar" aria-label="Selected notes">
      <span>{selected.length} selected</span>
      <button class="quiet" disabled={!selected.length} onclick={() => onopen(selected)}>Open</button>
      <button class="quiet" disabled={!selected.length} onclick={() => (picking = [...selected])}>Move to…</button>
      <button class="quiet" disabled={!selected.length} onclick={() => remove([...selected], selected.length === 1 ? "this note" : `${selected.length} notes`)}
        >Delete</button
      >
      <button class="quiet" onclick={endSelect}>Done</button>
    </div>
  {/if}

  {#if menu}
    <div class="menu" role="menu" use:fit style:left="{menu.x / uiZoom()}px" style:top="{menu.y / uiZoom()}px">
      {#if menu.note}
        {@const n = menu.note}
        <button role="menuitem" onclick={() => ((onopen([n.path])), (menu = null))}>Open</button>
        <button role="menuitem" onclick={() => rename(n.path, n.title, true)}>Rename</button>
        <button role="menuitem" onclick={() => ((store.pin(n, !n.pinned)), (menu = null))}>{n.pinned ? "Unpin" : "Pin to top"}</button>
        <button role="menuitem" onclick={() => editTags(n)}>Tags…</button>
        {#if canSync}
          {@const on = syncStore.noteSyncs(n.path, n.folder)}
          <button role="menuitem" onclick={() => (void syncStore.setNote(n.path, !on).catch(fail), (menu = null))}>{on ? "Stop syncing" : "Sync this note"}</button>
        {/if}
        <button role="menuitem" onclick={() => (((picking = [n.path])), (menu = null))}>Move to…</button>
        <button role="menuitem" class="danger" onclick={() => remove([n.path], `“${n.title}”`)}>Delete</button>
      {:else if menu.folder}
        {@const f = menu.folder}
        <button role="menuitem" onclick={() => rename(f.path, f.name, false)}>Rename</button>
        <div class="colors" role="group" aria-label="Folder colour">
          <button class="swatch none" aria-label="No colour" aria-pressed={!f.color} onclick={() => ((store.color(f, null)), (menu = null))}></button>
          {#each FOLDER_COLORS as [hex, name] (hex)}
            <button class="swatch" style:--ink={hex} aria-label={name} aria-pressed={f.color === hex} onclick={() => ((store.color(f, hex)), (menu = null))}></button>
          {/each}
        </div>
        <button role="menuitem" onclick={() => (((tplFolder = f)), (menu = null))}>Default template…</button>
        {#if canSync}
          {@const on = syncStore.scope.folders.includes(f.path)}
          <button role="menuitem" onclick={() => (void syncStore.setFolder(f.path, !on).catch(fail), (menu = null))}
            >{on ? "Stop syncing" : "Sync this folder"}</button
          >
        {/if}
        <button role="menuitem" onclick={() => (((picking = [f.path])), (menu = null))}>Move to…</button>
        <button role="menuitem" class="danger" onclick={() => remove([f.path], `the folder “${f.name}” and its notes`)}>Delete</button>
      {/if}
    </div>
  {/if}

  {#if drag}
    <div class="ghost" style:left="{drag.x}px" style:top="{drag.y}px" aria-hidden="true">{drag.label}</div>
  {/if}

  {#if picking}
    <div class="picker-wrap" role="presentation" onclick={(e) => e.target === e.currentTarget && (picking = null)}>
      <div class="picker" role="dialog" aria-modal="true" aria-labelledby="pick-title">
        <h2 id="pick-title">Move to</h2>
        <ul>
          <li><button onclick={() => moveTo(store.data?.root ?? "")}>Notes</button></li>
          {#each tree as { f, depth } (f.path)}
            <li><button style:padding-left="{depth * 20 + 12}px" style:--tag={f.color ?? "transparent"} class="tagged" onclick={() => moveTo(f.path)}>{f.name}</button></li>
          {/each}
        </ul>
        <div class="actions"><button class="quiet" onclick={() => (picking = null)}>Cancel</button></div>
      </div>
    </div>
  {/if}

  {#if tplFolder}
    {@const f = tplFolder}
    <div class="picker-wrap" role="presentation" onclick={(e) => e.target === e.currentTarget && (tplFolder = null)}>
      <div class="picker wide" role="dialog" aria-modal="true" aria-labelledby="tpl-title">
        <h2 id="tpl-title">Default template for “{f.name}”</h2>
        <p class="hint">New notes in this folder and its subfolders start with it. A subfolder can choose its own.</p>
        <div class="tpl-scroll">
          <TemplateCards
            selected={f.template}
            none="Same as the folder above"
            onpick={(id) => {
              tplFolder = null;
              store.setTemplate(f, id);
            }}
          />
        </div>
        <div class="actions"><button class="quiet" onclick={() => (tplFolder = null)}>Cancel</button></div>
      </div>
    </div>
  {/if}

  <AskDialog {ask} />
</section>

<style>
  .library {
    position: fixed;
    inset: 0;
    z-index: 4; /* over the drawing chrome */
    display: flex;
    flex-direction: column;
    background: var(--paper);
    color: var(--graphite);
    -webkit-user-select: none;
    user-select: none;
  }

  .top {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: max(10px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) 10px max(16px, env(safe-area-inset-left));
    border-bottom: 1px solid var(--rule);
  }
  .folder-sync {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    white-space: nowrap;
  }
  .places {
    display: flex;
    gap: 2px;
  }
  .places button {
    position: relative;
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--slate);
    transition:
      background-color var(--t-fast) var(--ease),
      color var(--t-fast) var(--ease);
  }
  .places button:hover {
    background: rgb(var(--shade-rgb) / 0.06);
  }
  .places button[aria-pressed="true"] {
    color: var(--graphite);
    font-weight: 500;
    background: var(--film);
  }
  /* The ledge, as on the note tabs. */
  .places button[aria-pressed="true"]::after {
    content: "";
    position: absolute;
    left: 14px;
    right: 14px;
    bottom: 4px;
    height: 2px;
    border-radius: 1px;
    background: var(--strata);
    animation: ledge-x var(--t-enter) var(--ease);
  }
  @keyframes ledge-x {
    from {
      scale: 0 1;
    }
  }
  .search {
    flex: 1;
    max-width: 420px;
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--surface);
    color: var(--slate);
  }
  .search:focus-within {
    outline: 2px solid var(--strata);
    outline-offset: 1px;
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    font: inherit;
    background: transparent;
    color: var(--graphite);
  }
  .more {
    position: relative;
  }

  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .icon {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
    background: transparent;
  }
  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .quiet {
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 12px;
    background: transparent;
  }

  .pulled {
    margin: -12px 0 8px;
    display: grid;
    place-items: center;
    overflow: hidden;
    font-size: 14px;
    transition: height 0.2s;
  }
  .pulled.live {
    transition: none;
  }
  .turning {
    animation: turn 1s linear infinite;
  }
  @keyframes turn {
    to {
      rotate: 1turn;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .turning {
      animation: none;
    }
  }

  .body {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    padding: 20px max(24px, env(safe-area-inset-right)) 96px max(24px, env(safe-area-inset-left));
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    margin-bottom: 16px;
  }
  .up svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .head .up {
    margin-left: -8px;
  }
  [data-drop].over {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
    background: rgb(var(--strata-rgb) / 0.08);
  }
  .ghost {
    position: fixed;
    z-index: 30;
    translate: -50% -130%;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--rule);
    box-shadow: 0 6px 20px rgb(var(--shade-rgb) / 0.18);
    font-size: 13px;
    pointer-events: none;
    white-space: nowrap;
  }
  .crumbs {
    flex-basis: 100%;
    display: flex;
    align-items: center;
    gap: 4px;
    color: var(--slate);
    font-size: 12px;
  }
  .crumbs button {
    border: 0;
    background: transparent;
    padding: 4px 2px;
    min-height: 32px;
    color: var(--slate);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  h1 {
    margin: 0;
    font-size: 29px;
    font-weight: 500;
  }
  .head .actions {
    margin-left: auto;
    display: flex;
    gap: 4px;
  }
  .hint,
  .install {
    display: flex;
    gap: 12px;
    align-items: center;
    margin: 12px 0 20px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--rule);
    color: var(--slate);
    line-height: 1.4;
    max-width: 72ch;
  }
  .install button {
    flex-shrink: 0;
  }
  .empty {
    color: var(--slate);
    max-width: 52ch;
    line-height: 1.45;
  }
  .empty {
    margin-top: 48px;
  }
  .error {
    color: var(--danger);
  }

  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 16px;
  }
  .chip {
    min-height: 32px;
    padding: 0 12px;
    border: 1px solid var(--rule);
    border-radius: 16px;
    background: transparent;
    color: var(--slate);
    position: relative;
  }
  .chip::after {
    content: "";
    position: absolute;
    inset: -6px 0;
  }
  .chip[aria-pressed="true"] {
    border-color: var(--strata);
    color: var(--strata);
    font-weight: 600;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    position: relative;
  }
  .kebab {
    position: absolute;
    right: 2px;
    width: 40px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--slate);
  }

  /* Folders: quiet tiles; a colour tag is a dot before the name. */
  .folders {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
    gap: 10px;
    margin-bottom: 28px;
  }
  .folders .kebab {
    top: 4px;
  }
  .folder {
    width: 100%;
    min-height: 56px;
    display: grid;
    text-align: left;
    gap: 2px;
    padding: 8px 44px 8px 16px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--surface);
  }
  .folder .name::before {
    content: "";
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 8px;
    border-radius: 50%;
    background: var(--tag);
    vertical-align: 1px;
  }

  .name {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    font-size: 12px;
    color: var(--slate);
  }
  .pin {
    vertical-align: -2px;
    color: var(--strata);
  }

  /*
   * Note cards are their first page, as paper. A note with more pages shows up to three
   * sheet edges under it, like layers in a rock face: the one memorable thing here.
   */
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
    gap: 32px 28px;
  }
  .cards .kebab {
    bottom: 0;
  }
  .note {
    width: 100%;
    display: grid;
    gap: 2px;
    padding: 0;
    border: 0;
    background: transparent;
    text-align: left;
  }
  .cards .note .name {
    margin-top: 10px;
    padding-right: 40px;
  }
  .cards .note .meta {
    padding-right: 40px;
  }
  .sheet {
    position: relative;
    display: block;
    aspect-ratio: 1 / 1.414;
    background: var(--surface);
    border: 1px solid var(--rule);
    border-radius: 3px;
    overflow: hidden;
  }
  /* Each layer is a white sheet with a hairline edge, stepped 3 px right and 4 px down. */
  .sheet[data-layers="1"] {
    box-shadow: 3px 4px 0 -1px var(--surface), 3px 4px 0 0 var(--rule);
  }
  .sheet[data-layers="2"] {
    box-shadow: 3px 4px 0 -1px var(--surface), 3px 4px 0 0 var(--rule), 6px 8px 0 -1px var(--surface), 6px 8px 0 0 var(--rule);
  }
  .sheet[data-layers="3"] {
    box-shadow:
      3px 4px 0 -1px var(--surface),
      3px 4px 0 0 var(--rule),
      6px 8px 0 -1px var(--surface),
      6px 8px 0 0 var(--rule),
      9px 12px 0 -1px var(--surface),
      9px 12px 0 0 var(--rule);
  }
  .sheet img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: top;
    display: block;
  }
  .broken {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 12px;
    text-align: center;
    font-size: 12px;
    color: var(--slate);
  }
  .sheet {
    transition:
      border-color var(--t-fast) var(--ease),
      translate var(--t-fast) var(--ease);
  }
  .note:hover .sheet,
  .note:focus-visible .sheet {
    border-color: var(--slate);
    translate: 0 -2px;
  }
  /* The one entrance: cards settle in, a few at a time. */
  .cards > li {
    animation: settle var(--t-enter) var(--ease) backwards;
    animation-delay: calc(min(var(--i, 0), 8) * 30ms);
  }
  @keyframes settle {
    from {
      opacity: 0;
      translate: 0 6px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .cards > li,
    .places button[aria-pressed="true"]::after {
      animation: none;
    }
    .sheet {
      transition: none;
    }
  }
  .picked .sheet,
  .note[aria-pressed="true"] .sheet {
    outline: 3px solid var(--strata);
    outline-offset: 2px;
  }

  .rows {
    display: grid;
    gap: 2px;
  }
  .rows .note,
  .row {
    min-height: 56px;
  }
  .rows .note {
    padding: 8px 48px 8px 12px;
    border-radius: 12px;
  }
  .rows .kebab {
    top: 6px;
  }
  .rows .note:hover,
  .rows .note[aria-pressed="true"] {
    background: var(--film);
  }
  ul.rows > li.row:has(> .name) {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 12px;
    border-bottom: 1px solid var(--rule);
  }
  li.row > .meta {
    flex: 1;
  }

  .selbar {
    position: fixed;
    left: 50%;
    bottom: max(16px, env(safe-area-inset-bottom));
    translate: -50% 0;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 4px 4px 16px;
    border: 1px solid var(--rule);
    border-radius: 22px;
    background: var(--film);
    backdrop-filter: blur(14px);
    box-shadow: var(--shadow);
  }
  .selbar span {
    margin-right: 8px;
    font-variant-numeric: tabular-nums;
  }

  .menu {
    position: fixed;
    z-index: 10;
    min-width: 200px;
    display: grid;
    padding: 6px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--paper);
    box-shadow: var(--shadow);
  }
  .menu.wide {
    position: absolute;
    right: 0;
    top: 48px;
    min-width: 260px;
    gap: 8px;
  }
  .menu button[role="menuitem"] {
    min-height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    text-align: left;
  }
  .menu button[role="menuitem"]:hover {
    background: var(--film);
  }
  .menu .danger {
    color: var(--danger);
  }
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
  fieldset label {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
  }
  fieldset input {
    accent-color: var(--strata);
    width: 18px;
    height: 18px;
    margin: 0;
  }
  .colors {
    display: flex;
    gap: 6px;
    padding: 8px 12px;
  }
  .swatch {
    width: 24px;
    height: 24px;
    padding: 0;
    border-radius: 50%;
    border: 2px solid var(--paper);
    background: var(--ink);
    box-shadow: 0 0 0 1px var(--rule);
  }
  .swatch.none {
    background: linear-gradient(135deg, transparent 45%, var(--slate) 45% 55%, transparent 55%), var(--surface);
  }
  .swatch[aria-pressed="true"] {
    box-shadow: 0 0 0 2px var(--strata);
  }

  .picker-wrap {
    position: fixed;
    inset: 0;
    z-index: 20;
    display: grid;
    place-items: center;
    background: rgb(var(--shade-rgb) / 0.28);
  }
  .picker {
    width: min(380px, calc(var(--vw, 100vw) - 32px));
    max-height: min(560px, calc(var(--vh, 100vh) - 64px));
    display: flex;
    flex-direction: column;
    padding: 20px 20px 12px;
    border: 1px solid var(--rule);
    border-radius: 16px;
    background: var(--paper);
    box-shadow: var(--shadow);
  }
  .picker h2 {
    margin: 0 0 10px;
    font-size: 19px;
  }
  .picker.wide {
    width: min(560px, calc(var(--vw, 100vw) - 32px));
  }
  .tpl-scroll {
    overflow-y: auto;
    margin: 8px 0;
  }
  .picker ul {
    overflow-y: auto;
  }
  .picker li button {
    width: 100%;
    min-height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    text-align: left;
    box-shadow: inset 4px 0 0 var(--tag, transparent);
  }
  .picker li button:hover {
    background: var(--film);
  }
  .picker .actions {
    display: flex;
    justify-content: flex-end;
    padding-top: 8px;
  }

  @media (max-width: 640px) {
    .top {
      flex-wrap: wrap;
    }
    .search {
      order: 3;
      flex-basis: 100%;
      max-width: none;
    }
    .cards {
      grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
      gap: 24px 14px;
    }
  }
</style>
