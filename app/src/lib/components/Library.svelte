<script lang="ts">
  import { native, type LibFolder, type LibNote } from "$lib/doc/io";
  import { uiZoom } from "./zoom";
  import { ANDROID, RAIL_MAX, RAIL_MIN, RAIL_SCALE, FOLDER_COLORS, type LibraryStore, type StartView } from "$lib/doc/library.svelte";
  const UI_SIZES = [[0.85, "Compact"], [1, "Standard"], [1.15, "Large"], [1.3, "Larger"]] as const;
  import type { Tabs } from "$lib/doc/tabs.svelte";
  import type { Sort } from "$lib/doc/arrange";
  import AskDialog, { type Ask } from "./AskDialog.svelte";
  import { measureRefresh } from "$lib/ink/fps";

  let {
    store,
    tabs,
    onopen,
    onnew,
    onback,
    onshortcuts,
  }: {
    store: LibraryStore;
    tabs: Tabs;
    onopen: (paths: string[]) => void;
    /** A new note in the given folder. */
    onnew: (folder: string) => void;
    /** Back to the open notes; absent when none are open. */
    onback?: () => void;
    onshortcuts?: () => void;
  } = $props();

  type Menu = { x: number; y: number; note?: LibNote; folder?: LibFolder };
  let menu: Menu | null = $state(null);
  let ask: Ask | null = $state(null);
  let picking: string[] | null = $state(null); // paths being moved
  let selecting = $state(false);
  let selected: string[] = $state([]);
  let showMore = $state(false);

  const SORTS: [Sort, string][] = [
    ["modified", "Last edited"],
    ["created", "Created"],
    ["name", "Name"],
  ];
  let displayHz = $state(0);
  measureRefresh().then((hz) => (displayHz = hz));
  const caps = $derived([120, 90, 60, 30].filter((r) => !displayHz || r < displayHz));

  const STARTS: [StartView, string][] = [
    ["resume", "Reopen the notes I had open"],
    ["home", "Show this library"],
    ["new", "Start a new note"],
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
  function press(node: HTMLElement, target: () => Omit<Menu, "x" | "y">) {
    let timer = 0;
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      timer = window.setTimeout(() => {
        const r = node.getBoundingClientRect();
        const z = uiZoom();
        menu = { x: Math.min(r.left + 24 * z, innerWidth - 216 * z), y: Math.min(r.top + 24 * z, innerHeight - 300 * z), ...target() };
        suppressClick = true;
      }, 500);
    };
    const cancel = () => clearTimeout(timer);
    node.addEventListener("pointerdown", down);
    node.addEventListener("pointerup", cancel);
    node.addEventListener("pointercancel", cancel);
    node.addEventListener("pointermove", cancel);
    return { destroy: () => cancel() };
  }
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
    if (to) tabs.retarget([[path, to]]);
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

  async function moveTo(dest: string) {
    const paths = picking ?? [];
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
    if (showMore && !t.closest(".more")) showMore = false;
  }}
  onkeydown={(e) => {
    if (e.key !== "Escape" || ask) return;
    if (menu || showMore || picking) e.preventDefault();
    menu = null;
    showMore = false;
    picking = null;
  }}
/>

<section class="library" aria-label="Library">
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
    <div class="more">
      <button class="icon" aria-label="Library options" aria-expanded={showMore} onclick={() => (showMore = !showMore)}>
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
      </button>
      {#if showMore}
        <div class="menu wide" role="group" aria-label="Library options">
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
          <fieldset>
            <legend>When Strata opens</legend>
            {#each STARTS as [id, label] (id)}
              <label><input type="radio" name="start" checked={store.prefs.start === id} onchange={() => store.setPref("start", id)} />{label}</label>
            {/each}
          </fieldset>
          <h3 class="section">Input</h3>
          <fieldset>
            <legend>Pen side button</legend>
            {#each [["erase-cut", "Erase, cutting where it passes"], ["erase-whole", "Erase whole strokes"], ["lasso", "Lasso"], ["none", "Nothing"]] as const as [v, label] (v)}
              <label><input type="radio" name="pen-button" checked={store.prefs.penButton === v} onchange={() => store.setPref("penButton", v)} />{label}</label>
            {/each}
          </fieldset>
          <fieldset>
            <legend>Fingers on the canvas</legend>
            <label><input type="radio" name="finger" checked={store.prefs.finger === "auto"} onchange={() => store.setPref("finger", "auto")} />Draw until a pen is used, then navigate</label>
            <label><input type="radio" name="finger" checked={store.prefs.finger === "draw"} onchange={() => store.setPref("finger", "draw")} />Always draw</label>
            <label><input type="radio" name="finger" checked={store.prefs.finger === "navigate"} onchange={() => store.setPref("finger", "navigate")} />Only navigate</label>
          </fieldset>
          <fieldset>
            <legend>Shapes (draw, then hold still)</legend>
            {#each [[350, "Snap quickly"], [500, "Snap after half a second"], [800, "Snap after a long hold"], [0, "Never snap"]] as [ms, label] (ms)}
              <label><input type="radio" name="shape-hold" checked={store.prefs.shapeHold === ms} onchange={() => store.setPref("shapeHold", +ms)} />{label}</label>
            {/each}
            <label><input type="checkbox" checked={store.prefs.shapesEditable} onchange={(e) => store.setPref("shapesEditable", e.currentTarget.checked)} />Shapes stay editable (select one to get its handles back)</label>
          </fieldset>
          <fieldset>
            <legend>Tool wheel opens with</legend>
            <label><input type="checkbox" checked={store.prefs.wheelHold} onchange={(e) => store.setPref("wheelHold", e.currentTarget.checked)} />Press and hold a finger</label>
            <label><input type="checkbox" checked={store.prefs.wheelRightClick} onchange={(e) => store.setPref("wheelRightClick", e.currentTarget.checked)} />Right-click</label>
            {#if ANDROID || store.prefs.hoverButtonSeen}
              <label><input type="checkbox" checked={store.prefs.wheelPenHover} onchange={(e) => store.setPref("wheelPenHover", e.currentTarget.checked)} />Pen side button, pressed while hovering</label>
            {/if}
            <label><input type="checkbox" checked={store.prefs.wheelPinned} onchange={(e) => store.setPref("wheelPinned", e.currentTarget.checked)} />Keep a small wheel in the corner</label>
            <p class="aside">The Tab key opens it too (change it under Keyboard shortcuts).</p>
          </fieldset>
          <h3 class="section">Display</h3>
          <fieldset>
            <legend>Interface size</legend>
            {#each UI_SIZES as [v, name] (v)}
              <label><input type="radio" name="ui" checked={(store.prefs.uiScale ?? 1) === v} onchange={() => store.setPref("uiScale", v)} />{name}</label>
            {/each}
          </fieldset>
          <fieldset>
            <legend>Toolbar size</legend>
            <label class="range">
              <input
                type="range"
                min={RAIL_MIN}
                max={RAIL_MAX}
                step="0.05"
                value={store.prefs.rail.scale ?? RAIL_SCALE}
                onchange={(e) => store.setPref("rail", { ...store.prefs.rail, scale: +e.currentTarget.value })}
              />
              {Math.round((store.prefs.rail.scale ?? RAIL_SCALE) * 100)}%
            </label>
            <p class="aside">Or drag the tab on the toolbar's edge.</p>
          </fieldset>
          <fieldset>
            <legend>Brush images</legend>
            <label><input type="radio" name="quality" checked={store.prefs.imageQuality === "standard"} onchange={() => store.setPref("imageQuality", "standard")} />Standard (faster, less memory)</label>
            <label><input type="radio" name="quality" checked={store.prefs.imageQuality === "high"} onchange={() => store.setPref("imageQuality", "high")} />High detail</label>
          </fieldset>
          <fieldset>
            <legend>Frame rate when panning and zooming</legend>
            <label><input type="radio" name="fps" checked={!store.prefs.fps} onchange={() => store.setPref("fps", 0)} />Highest your display allows{displayHz ? ` (${displayHz} Hz)` : ""}</label>
            {#each caps as r (r)}
              <label><input type="radio" name="fps" checked={store.prefs.fps === r} onchange={() => store.setPref("fps", r)} />{r} fps (saves battery)</label>
            {/each}
          </fieldset>
          {#if onshortcuts}
            <button class="shortcuts" onclick={() => ((showMore = false), onshortcuts())}>Keyboard shortcuts</button>
          {/if}
        </div>
      {/if}
    </div>
  </header>

  <div class="body">
    {#if !native}
      <p class="empty">The library shows your Strata notes folder. It works in the installed app, not in a browser tab.</p>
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
              <button onclick={() => (store.folder = c.path === store.data?.root ? "" : c.path)}>{c.name}</button>
              <span aria-hidden="true">/</span>
            {/each}
          </nav>
        {/if}
        <h1>{searching ? "Search results" : heading}</h1>
        <div class="actions">
          {#if store.place === "folder" && !searching}
            <button class="quiet" onclick={newFolder}>New folder</button>
          {/if}
          <button class="quiet" aria-pressed={selecting} onclick={() => (selecting ? endSelect() : (selecting = true))}>
            {selecting ? "Done" : "Select"}
          </button>
          <button class="primary" onclick={() => onnew(store.place === "folder" ? store.here : store.data?.root ?? "")}>New note</button>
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
                style:--tag={f.color ?? "var(--rule)"}
                onclick={() => (store.folder = f.path)}
                oncontextmenu={(e) => openMenu(e, { folder: f })}
                use:press={() => ({ folder: f })}
              >
                <span class="name">{f.name}</span>
                <span class="meta">{store.folderNoteCount(f.path)} {store.folderNoteCount(f.path) === 1 ? "note" : "notes"}</span>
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
          {#each shown as n (n.path)}
            <li class:row={store.prefs.view === "list"} class:picked={selected.includes(n.path)}>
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
    <div class="menu" role="menu" style:left="{menu.x / uiZoom()}px" style:top="{menu.y / uiZoom()}px">
      {#if menu.note}
        {@const n = menu.note}
        <button role="menuitem" onclick={() => ((menu = null), onopen([n.path]))}>Open</button>
        <button role="menuitem" onclick={() => rename(n.path, n.title, true)}>Rename</button>
        <button role="menuitem" onclick={() => ((menu = null), store.pin(n, !n.pinned))}>{n.pinned ? "Unpin" : "Pin to top"}</button>
        <button role="menuitem" onclick={() => editTags(n)}>Tags…</button>
        <button role="menuitem" onclick={() => ((menu = null), (picking = [n.path]))}>Move to…</button>
        <button role="menuitem" class="danger" onclick={() => remove([n.path], `“${n.title}”`)}>Delete</button>
      {:else if menu.folder}
        {@const f = menu.folder}
        <button role="menuitem" onclick={() => rename(f.path, f.name, false)}>Rename</button>
        <div class="colors" role="group" aria-label="Folder colour">
          <button class="swatch none" aria-label="No colour" aria-pressed={!f.color} onclick={() => ((menu = null), store.color(f, null))}></button>
          {#each FOLDER_COLORS as [hex, name] (hex)}
            <button class="swatch" style:--ink={hex} aria-label={name} aria-pressed={f.color === hex} onclick={() => ((menu = null), store.color(f, hex))}></button>
          {/each}
        </div>
        <button role="menuitem" onclick={() => ((menu = null), (picking = [f.path]))}>Move to…</button>
        <button role="menuitem" class="danger" onclick={() => remove([f.path], `the folder “${f.name}” and its notes`)}>Delete</button>
      {/if}
    </div>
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
  .places {
    display: flex;
    gap: 2px;
  }
  .places button {
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--slate);
  }
  .places button[aria-pressed="true"] {
    color: var(--graphite);
    font-weight: 600;
    background: var(--film);
    box-shadow: inset 0 -2px 0 var(--strata);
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
    border-radius: 22px;
    background: #fff;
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
  .quiet,
  .primary {
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 12px;
    background: transparent;
  }
  .quiet[aria-pressed="true"] {
    background: var(--film);
  }
  .primary {
    background: var(--strata);
    color: #fff;
    font-weight: 600;
  }

  .body {
    flex: 1;
    overflow-y: auto;
    padding: 20px max(24px, env(safe-area-inset-right)) 96px max(24px, env(safe-area-inset-left));
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    margin-bottom: 16px;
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
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .head .actions {
    margin-left: auto;
    display: flex;
    gap: 4px;
  }
  .hint,
  .empty {
    color: var(--slate);
    max-width: 52ch;
    line-height: 1.45;
  }
  .empty {
    margin-top: 48px;
  }
  .error {
    color: #a93a2a;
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

  /* Folders: a coloured tag on a quiet tile. */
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
    padding: 8px 44px 8px 18px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: #fff;
    box-shadow: inset 6px 0 0 var(--tag);
  }

  .name {
    font-weight: 600;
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
    grid-template-columns: repeat(auto-fill, minmax(156px, 184px));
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
    background: #fff;
    border: 1px solid var(--rule);
    border-radius: 3px;
    overflow: hidden;
  }
  /* Each layer is a white sheet with a hairline edge, stepped 3 px right and 4 px down. */
  .sheet[data-layers="1"] {
    box-shadow: 3px 4px 0 -1px #fff, 3px 4px 0 0 var(--rule);
  }
  .sheet[data-layers="2"] {
    box-shadow: 3px 4px 0 -1px #fff, 3px 4px 0 0 var(--rule), 6px 8px 0 -1px #fff, 6px 8px 0 0 var(--rule);
  }
  .sheet[data-layers="3"] {
    box-shadow:
      3px 4px 0 -1px #fff,
      3px 4px 0 0 var(--rule),
      6px 8px 0 -1px #fff,
      6px 8px 0 0 var(--rule),
      9px 12px 0 -1px #fff,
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
  .note:hover .sheet,
  .note:focus-visible .sheet {
    border-color: var(--slate);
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
  .menu .section {
    margin: 8px 6px 0;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
    font-size: 13px;
    font-weight: 600;
  }
  .aside {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--slate);
  }
  .menu .shortcuts {
    min-height: 44px;
    margin: 0 6px 4px;
    border: 0;
    border-radius: 8px;
    background: var(--rule);
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .menu .danger {
    color: #a93a2a;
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
    background: linear-gradient(135deg, transparent 45%, var(--slate) 45% 55%, transparent 55%), #fff;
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
    background: rgb(34 40 42 / 0.28);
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
  .range {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .range input {
    flex: 1;
  }
</style>
