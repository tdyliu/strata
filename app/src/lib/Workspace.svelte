<script lang="ts">
  import "@fontsource-variable/atkinson-hyperlegible-next";
  import { onMount, tick, untrack } from "svelte";
  import { compareBackends, dropWebGpu, gpuStatus, prepareGpu } from "$lib/ink/gpu/pick";
  import { emitterOptions } from "$lib/brush/emitter";
  import Tour from "$lib/components/Tour.svelte";
  import { fit } from "$lib/components/fit";
  import { keepScroll } from "$lib/components/scroll";
  import BrushIcon from "$lib/components/BrushIcon.svelte";
  import { brushKind, kindColor } from "$lib/brush/kind";
  import type { BrushDef } from "$lib/brush/def";
  import BrushSample from "$lib/components/BrushSample.svelte";
  import BrushPicker from "$lib/components/BrushPicker.svelte";
  import LayersPanel from "$lib/components/LayersPanel.svelte";
  import InsertMenu from "$lib/components/InsertMenu.svelte";
  import { runCommand } from "$lib/plugins/run";
  import type { Options } from "$lib/plugins/manifest";
  import PluginPanel from "$lib/components/PluginPanel.svelte";
  import { plugins, type ActiveCommand } from "$lib/plugins/store.svelte";
  import TextEditor from "$lib/components/TextEditor.svelte";
  import CropHandles from "$lib/components/CropHandles.svelte";
  import { clipboardImages, insertImages } from "$lib/items/insert";
  import ShortcutsPanel from "$lib/components/ShortcutsPanel.svelte";
  import { ColorStore, INKS } from "$lib/color.svelte";
  import { RAIL_MAX, RAIL_MIN, RAIL_SCALE, RAIL_WIDE, RAIL_WIDE_SCALE, endPreview, holdZoom, liveSizes, previewSize } from "$lib/doc/library.svelte";
  import Welcome from "$lib/components/Welcome.svelte";
  import Settings from "$lib/components/Settings.svelte";
  import ColorPicker from "$lib/components/ColorPicker.svelte";
  import ToolWheel from "$lib/components/ToolWheel.svelte";
  import { hoverPress } from "$lib/components/wheel";
  import { dispatch, keysOf, registerCommand, type Command } from "$lib/commands";
  import BrushEditor from "$lib/components/BrushEditor.svelte";
  import { precise } from "$lib/components/precise";
  import { sizeLabel, snapSize } from "$lib/brush/units";
  import { setImageQuality } from "$lib/brush/quality";
  import TabStrip from "$lib/components/TabStrip.svelte";
  import CloseDialog from "$lib/components/CloseDialog.svelte";
  import PasswordDialog from "$lib/components/PasswordDialog.svelte";
  import PdfSaveDialog from "$lib/components/PdfSaveDialog.svelte";
  import ExportSheet from "$lib/components/ExportSheet.svelte";
  import RevisionBrowser from "$lib/components/RevisionBrowser.svelte";
  import AskDialog from "$lib/components/AskDialog.svelte";
  import { syncCacheCap } from "$lib/pdf/bg";
  import Library from "$lib/components/Library.svelte";
  import PageManager from "$lib/components/PageManager.svelte";
  import ShapeHandles from "$lib/components/ShapeHandles.svelte";
  import PageGaps from "$lib/components/PageGaps.svelte";
  import SelectionOverlay from "$lib/components/SelectionOverlay.svelte";
  import TextLayer from "$lib/components/TextLayer.svelte";
  import FormLayer from "$lib/components/FormLayer.svelte";
  import SignaturePad from "$lib/components/SignaturePad.svelte";
  import { readBg } from "$lib/doc/background";
  import { ANDROID, LibraryStore } from "$lib/doc/library.svelte";
  import { updatesFor } from "$lib/updates.svelte";
  import { NoteDoc } from "$lib/doc/note";
  import { listen } from "@tauri-apps/api/event";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { NOTES_MOVED, canSave, canSync, native, notesMoveResult, shareKeysAdd, shareKeysGet, startupPaths } from "$lib/doc/io";
  import { startSync, syncStore } from "$lib/doc/sync.svelte";
  import { Tabs, type Tab } from "$lib/doc/tabs.svelte";
  import { loadCollab } from "$lib/collab/load";
  import { COLLAB_PREFS, loadCollabPrefs, PAGES_BASE, signalingUrls } from "$lib/collab/settings";
  import JoinDialog from "$lib/components/JoinDialog.svelte";
  import { deviceLabel } from "$lib/doc/manifest";
  import type { CollabStore } from "$lib/collab";
  import ShareSheet from "$lib/components/ShareSheet.svelte";
  import PresenceBar from "$lib/components/PresenceBar.svelte";
  import CollabCursors from "$lib/components/CollabCursors.svelte";
  import LaserLayer from "$lib/components/LaserLayer.svelte";
  import LaserMenu from "$lib/components/LaserMenu.svelte";
  import FloatingEraser from "$lib/components/FloatingEraser.svelte";
  import { reloadApp, setBeforeReload, watchWebUpdates, webUpdate } from "$lib/web/update.svelte";
  import { LASER_COLORS, type LaserLook, type LaserStyle } from "$lib/ink/laser";
  import { SvelteMap } from "svelte/reactivity";
  import { allowedTools, type ToolId } from "$lib/collab/tools";
  import type { GuestStore } from "$lib/collab/guest.svelte";
  import { library as brushes } from "$lib/brush/library.svelte";
  import { isPressureSpec, type PressureSpec } from "$lib/ink/pressure";
  import { InkEngine, brushTool, type EngineState } from "$lib/ink/engine";
  import { places } from "$lib/doc/places";
  import { theme } from "$lib/theme/apply.svelte";
  import { flipInk, hsl } from "$lib/ink/flip";

  const PRESSURE_KEY = "strata.pressure";

  /** Saved pressure response; also migrates the v0.1.0 single-number setting. */
  function savedPressure(): PressureSpec | undefined {
    try {
      const v = JSON.parse(localStorage.getItem(PRESSURE_KEY) ?? "null");
      if (isPressureSpec(v)) return v;
    } catch {
      // unreadable: fall through to the old key or the default
    }
    const old = { kind: "exp", k: Number.parseFloat(localStorage.getItem("strata.pressureK") ?? "") };
    return isPressureSpec(old) ? old : undefined;
  }
  let saveTimer = 0;
  function setPressure(spec: PressureSpec) {
    engine?.set({ pressure: spec });
    clearTimeout(saveTimer); // drags change it every frame; write once it settles
    saveTimer = window.setTimeout(() => {
      localStorage.setItem(PRESSURE_KEY, JSON.stringify(spec));
      localStorage.removeItem("strata.pressureK");
    }, 300);
  }

  let canvas = $state<HTMLCanvasElement>()!; // replaced when the drawing backend changes
  let engine: InkEngine | undefined = $state();
  // raw: the engine hands over a fresh object each change. A deep $state would wrap its nested objects
  // (pressure, view, layers) in new proxies every time, so everything reading them reran every frame.
  let s: EngineState | undefined = $state.raw();
  let showSignature = $state(false);
  /** Some page shows a PDF: offer text selection, signing and redaction. */
  const hasPdf = $derived((void s?.pages, !!engine?.pages.some((p) => readBg(p.y)?.kind === "pdf")));
  let error = $state("");
  let hud = $state(new URLSearchParams(location.search).has("hud"));
  let lat = $state({ n: 0, p50: 0, p95: 0, max: 0 });
  const tabs = new Tabs();
  const library = new LibraryStore();
  tabs.templateFor = (path) => library.templateFor(path);
  let showLibrary = $state(false);
  let showPages = $state(false);
  /** The revision browser is open over the active note. */
  let history = $state(false);
  /** The active tab is a note with saved revisions. */
  const hasHistory = () => tabs.active?.kind === "note" && [...tabs.active.files.keys()].some((k) => k.startsWith("snapshots/"));
  /** Export sheet open, with the page manager's selection (if it opened it). */
  let exporting: number[] | null = $state(null);
  $effect(() => {
    if (tabs.exportAsk) {
      tabs.exportAsk = false;
      exporting = [];
    }
  });
  let showBrushes = $state(false);
  let showLayers = $state(false);
  let showInsert = $state(false);
  /** The laser's style and colour menu (tap the laser button again). */
  let showLaser = $state(false);
  const LASER_KEY = "strata.laser.v2"; // v2: the fading mark became the default
  let laserPrefs = $state<{ style: LaserStyle; look: LaserLook; color: string }>({ style: "ink", look: "neon", color: LASER_COLORS[0] });
  try {
    Object.assign(laserPrefs, JSON.parse(localStorage.getItem(LASER_KEY) ?? "{}"));
  } catch {}
  $effect(() => {
    if (!engine) return;
    engine.laser.style = laserPrefs.style;
    engine.laser.look = laserPrefs.look;
    engine.laser.color = laserPrefs.color;
    localStorage.setItem(LASER_KEY, JSON.stringify(laserPrefs));
  });
  function tapLaser() {
    if (s?.tool === "laser") showLaser = !showLaser;
    else {
      engine?.set({ tool: "laser" });
      showBrushes = showLayers = showColors = showInsert = showLaser = false;
    }
  }
  /** Pictures from the file picker, a paste or a drop, onto the active note. */
  async function addImages(list: File[], screen?: [number, number]) {
    const tab = tabs.active;
    if (!engine || !tab || !list.length) return;
    try {
      await insertImages(engine, tab.files, list, screen);
    } catch (e) {
      tab.error = `Couldn't add the picture: ${e}`;
    }
  }
  function onPaste(e: ClipboardEvent) {
    const t = e.target as HTMLElement | null;
    if (t?.closest("input, textarea, [contenteditable]")) return;
    const imgs = clipboardImages(e.clipboardData);
    const plain = e.clipboardData?.getData("text/plain") ?? "";
    if (guest && ((imgs.length && !can("paste")) || (!imgs.length && plain.trim() && !can("textbox")))) {
      e.preventDefault();
      guestNotice = imgs.length ? "You can't paste pictures into this note" : "You can't paste text into this note";
      return;
    }
    if (imgs.length) {
      e.preventDefault();
      addImages(imgs);
    } else if (plain.trim() && engine && tabs.active) {
      e.preventDefault();
      engine.addTextBox(plain);
    }
  }
  function onDrop(e: DragEvent) {
    const imgs = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (!imgs.length || !can("insert")) return;
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    addImages(imgs, [e.clientX - r.left, e.clientY - r.top]);
  }
  let showShortcuts = $state(false);
  let showSettings = $state(false);
  let collab: CollabStore | null = $state(null);
  let sharing = $state(false);

  /** The browser guest page passes its guest; the app opens `strata://join` links as guest tabs. */
  let { guest: solo = null }: { guest?: GuestStore | null } = $props();
  const guests = new SvelteMap<string, GuestStore>();
  const guest = $derived(tabs.active ? (guests.get(tabs.active.id) ?? null) : null);
  const tools = $derived(guest ? allowedTools(guest.perms, guest.role) : null);
  const can = (id: ToolId) => !tools || tools.has(id);
  const presence = $derived.by(() => (guest ? guest.presence : tabs.active && collab ? collab.presence(tabs.active.id) : null));
  let guestNotice = $state("");

  /** What a plugin's command has to say, for a few seconds. */
  let pluginNotice = $state("");
  let pluginTimer = 0;
  function say(text: string, ms = 6000) {
    pluginNotice = text;
    clearTimeout(pluginTimer);
    if (ms) pluginTimer = window.setTimeout(() => (pluginNotice = ""), ms);
  }
  let pluginBusy = false;
  /** A plugin command with options, open in its panel. */
  let pluginPanel: ActiveCommand | null = $state.raw(null);
  const openPlugin = (c: ActiveCommand) => ((showInsert = false), c.command.fields.length || c.command.tool ? void (pluginPanel = c) : void runPluginCommand(c));
  async function runPluginCommand(c: ActiveCommand, options?: Options) {
    const files = tabs.active?.files;
    if (!engine || !files || pluginBusy) return;
    pluginBusy = true;
    say(`${c.command.label}\u2026`, 0);
    try {
      say(await runCommand(engine, c, files, options));
    } catch (e) {
      say(`${c.command.label} didn't work. ${e instanceof Error ? e.message : e}`, 12_000);
    } finally {
      pluginBusy = false;
    }
  }
  // Plugin commands take shortcuts like any other command (Settings > Keyboard shortcuts).
  $effect(() => {
    const offs = plugins.commands().map((c) =>
      registerCommand({
        id: `plugin:${c.plugin.manifest.id}/${c.command.id}`,
        label: `${c.command.label} (${c.plugin.manifest.name})`,
        keys: c.command.keys,
        when: () => !!engine && !showLibrary && !history && !guest,
        run: () => openPlugin(c),
      }),
    );
    return () => offs.forEach((off) => off());
  });
  async function redrawPages() {
    while (engine?.state.drawing) await new Promise((ok) => setTimeout(ok, 50));
    engine?.load(engine.doc, engine.view);
  }
  // A plugin's page templates came or went: the open note reads its pages again.
  $effect(() => {
    if (plugins.changed) void redrawPages();
  });
  $effect(() => {
    const n = guest?.notice;
    if (!n) return;
    guestNotice = n;
    guest!.notice = "";
    const t = setTimeout(() => (guestNotice = ""), 3000);
    return () => clearTimeout(t);
  });

  function attachGuest(g: GuestStore, title: string) {
    const t = tabs.openGuest(g.doc, title);
    guests.set(t.id, g);
    g.onDoc = (d) => tabs.replaceDoc(t, d);
  }

  let joinAsk = $state(false);
  /** The Join box: a link (web or strata://) carries the invite; a code is looked up on the signaling service. */
  async function joinFrom(text: string): Promise<string | null> {
    const t = text.trim();
    const m = await loadCollab();
    if (!m) return `Collaboration is turned off. Turn it on in Settings, under ${canSync ? "Sync" : "Sharing"}.`;
    const hash = t.indexOf("join#");
    let token = hash >= 0 ? t.slice(hash + 5) : null;
    if (!token) {
      const code = t.toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (code.length !== 8) return "That isn't a link or an 8-character code.";
      const c = new m.SignalClient(signalingUrls(loadCollabPrefs()));
      token = await c.getCode(code, 6000);
      c.close();
      if (!token)
        return `No note is shared with that code right now. Codes work while the note is open on the sharing device, and need the signaling server set in Settings, under ${canSync ? "Sync" : "Sharing"}. A link from the installed app works without it on the same Wi-Fi.`;
    }
    await joinLink(token);
    return null;
  }

  /** `strata://join#<invite>`: the shared note opens in a guest tab next to the user's own. */
  async function joinLink(token: string) {
    const m = await loadCollab();
    if (!m) {
      if (tabs.active) tabs.active.notice = "Collaboration is turned off in Settings";
      return;
    }
    showLibrary = false;
    const g = new m.GuestStore({ start: m.startSession, now: Date.now, busy: () => !!engine?.state.drawing });
    attachGuest(g, "Shared note");
    await g.start(token, m.savedName() || (await deviceLabel()));
  }

  async function saveGuestCopy() {
    const t = tabs.active;
    if (!t || !guest?.invite?.save) return;
    if (!canSave) return void (exporting = []);
    t.docId = ""; // a copy is its own note, never the shared one's room
    await tabs.save(t, true);
  }

  /** The tab's note syncs to this person's other devices. */
  function syncs(t: Tab): boolean {
    if (!t.path || t.kind !== "note" || !syncStore.scope.enabled) return false;
    return syncStore.noteSyncs(t.path, t.path.slice(0, Math.max(t.path.lastIndexOf("\\"), t.path.lastIndexOf("/"))));
  }
  // What syncs loads after the tabs do, and can change while they are open.
  $effect(() => {
    void syncStore.scope;
    const c = collab;
    if (c) untrack(() => c.apply(tabs.list.filter((t) => !t.guest)));
  });

  /** Collaboration loads only when it isn't turned off (Settings), and only where notes can be saved. */
  async function startCollab() {
    if (!canSave) return;
    const m = await loadCollab();
    if (!m) return;
    const { invoke } = await import("@tauri-apps/api/core");
    const name = native ? await deviceLabel() : m.savedName() || "Web app";
    const store = new m.CollabStore({
      prefs: loadCollabPrefs,
      save: (t) => tabs.save(t as Tab),
      keys: shareKeysGet,
      addKeys: shareKeysAdd,
      auto: (t) => syncs(t as Tab),
      busy: () => !!engine?.state.drawing,
      // A browser can't run a server on its own Wi-Fi: the web app shares through the internet service only.
      lan: () => (native ? invoke<string>("lan_signal_start").catch(() => null) : Promise.resolve(null)),
      lanStop: () => void (native && invoke("lan_signal_stop").catch(() => {})),
      start: m.startSession,
      codes: (urls, room) => {
        const c = new m.SignalClient(urls, WebSocket);
        c.join(room, crypto.randomUUID());
        return c;
      },
      replaceDoc: (t) => t.doc, // members never reset; guests open through /join
      name: () => name,
      pagesBase: PAGES_BASE,
    });
    collab = store;
    Object.assign(window, { __strataCollab: store }); // scripts/check-phase9.mjs
    tabs.onOpened = (t) => void (t.guest || store.open(t));
    tabs.onNewIdentity = (t) => (store.close(t), void store.open(t));
    for (const t of tabs.list) if (!t.guest) void store.open(t);
  }
  let showColors = $state(false);
  /** The floating tool wheel's centre, in window pixels. */
  let wheel = $state<{ x: number; y: number; keyboard?: boolean } | null>(null);
  let lastPointer: { x: number; y: number } | null = null;
  /** A brush's own ink: the one it was last used with, else its kind's (highlighters start yellow), else the current ink. */
  const slotColor = (b: { id: string; base: string | null; def: BrushDef }) => brushes.colors[b.id] ?? kindColor(brushKind(b.def, b.base ?? undefined)) ?? s?.color ?? "#22282A";
  // Each brush keeps its colour: picking a brush brings its ink back, and changing the ink is remembered for that brush.
  const inkNow = $derived(s?.color);
  const ready = $derived(!!s); // once the engine is up: its first ink must not overwrite the brush's
  $effect(() => {
    const id = brushes.active;
    if (!ready) return;
    const b = untrack(() => brushes.find(id));
    if (!b || !engine) return;
    const c = untrack(() => slotColor(b));
    if (c !== untrack(() => s?.color)) engine.set({ color: c });
  });
  $effect(() => {
    const c = inkNow;
    if (c && ready) untrack(() => brushes.setColor(brushes.active, c));
  });
  /** What one finger does right now (Automatic draws until a pen has been used on this device). */
  const fingersDraw = $derived(library.prefs.finger === "draw" || (library.prefs.finger === "auto" && !library.prefs.penSeen));
  /** "near": while drawing, only the controls the pen comes close to fade. */
  let chromeEl: HTMLDivElement | undefined = $state();
  const NEAR = 120; // px from a group's edge
  $effect(() => {
    if (!s?.drawing || library.prefs.dim !== "near" || !chromeEl) return;
    const groups = [...chromeEl.children] as HTMLElement[];
    const rects = groups.map((g) => g.getBoundingClientRect());
    const move = (e: PointerEvent) => {
      groups.forEach((g, i) => {
        const r = rects[i];
        const dx = Math.max(r.left - e.clientX, 0, e.clientX - r.right);
        const dy = Math.max(r.top - e.clientY, 0, e.clientY - r.bottom);
        g.classList.toggle("near", Math.hypot(dx, dy) < NEAR);
      });
    };
    window.addEventListener("pointermove", move, true);
    return () => {
      window.removeEventListener("pointermove", move, true);
      groups.forEach((g) => g.classList.remove("near"));
    };
  });
  /** A pen is hovering over the page (the ring's position is set straight on its element). */
  let penIn = $state(false);
  let ringEl: HTMLDivElement | undefined = $state();
  $effect(() => {
    emitterOptions.smooth = library.prefs.smoothInk;
  });
  $effect(() => {
    engine?.setArrange(library.prefs.arrange);
  });
  const penRing = $derived(library.prefs.penRing && !!s && brushTool(s.tool) && s.tool !== "eraser" && !s.drawing);
  /** Moves the ring from the event itself: no reactive update, no layout, and to where the pen is headed. */
  function placeRing(e: PointerEvent) {
    if (e.pointerType !== "pen") return;
    if (e.buttons !== 0) return void (penIn = false);
    const p = e.getPredictedEvents?.().at(-1) ?? e;
    if (ringEl) ringEl.style.transform = `translate(${p.clientX}px, ${p.clientY}px) translate(-50%, -50%)`;
    if (!penIn) penIn = true;
  }
  const openWheel = (x: number, y: number, keyboard = false) => {
    showBrushes = showLayers = showColors = showInsert = showLaser = false;
    wheel = { x, y, keyboard };
  };
  const colors = new ColorStore();
  const rail = $derived(library.prefs.rail);
  /** Interface size for every control (not the ink), and the toolbar's own size on top. */
  const uiScale = $derived(liveSizes.ui ?? library.prefs.uiScale ?? 1);
  const railScale = $derived(liveSizes.rail ?? library.prefs.rail.scale ?? RAIL_SCALE);
  /**
   * Auto-hide, like a taskbar: the toolbar slides off the screen and comes back when a hovering pen or mouse
   * nears its edge, or a finger taps the strip there. It leaves again once the pointer moves off it, 4 s after a
   * tap, or when writing starts.
   */
  let railPeek = $state(false);
  let peekTimer = 0;
  const railFolded = $derived(rail.collapsed);
  const railAway = $derived(library.prefs.railAuto && !railPeek && !library.prefs.railHidden);
  function peek(ms = 4000) {
    railPeek = true;
    clearTimeout(peekTimer);
    peekTimer = window.setTimeout(() => (railPeek = false), ms);
  }
  $effect(() => {
    if (s?.drawing) untrack(() => (railPeek = false));
  });
  /** A wide toolbar adds a column: more pinned brushes and a full palette of colours. */
  const railWide = $derived(railScale >= RAIL_WIDE);
  const clampRail = (v: number) => Math.round(Math.min(RAIL_MAX, Math.max(RAIL_MIN, v)) * 100) / 100;

  /** Drag the tab on the rail's outer edge: away from the window edge grows it, towards shrinks it. */
  function resizeDown(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture?.(e.pointerId);
    const start = railScale;
    const across = (rail.edge === "left" || rail.edge === "right" ? 62 : 68) * uiScale; // rail thickness, px
    const sign = rail.edge === "right" || rail.edge === "bottom" ? -1 : 1;
    const sizeAt = (ev: PointerEvent) => {
      const d = rail.edge === "left" || rail.edge === "right" ? ev.clientX - e.clientX : ev.clientY - e.clientY;
      return clampRail(start + (sign * d) / across); // the edge follows the pointer
    };
    const move = (ev: PointerEvent) => {
      previewSize("rail", sizeAt(ev));
    };
    const up = (ev: PointerEvent) => {
      const v = sizeAt(ev) >= RAIL_WIDE ? RAIL_WIDE_SCALE : RAIL_SCALE; // two widths, standard and wide
      if (v !== start) setRail({ scale: v });
      endPreview("rail");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  function resizeKey(e: KeyboardEvent) {
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    setRail({ scale: d > 0 ? RAIL_WIDE_SCALE : RAIL_SCALE });
  }
  const setRail = (patch: Partial<typeof rail>) => library.setPref("rail", { ...rail, ...patch });
  /** The pinned wheel sits in the corner away from the rail. */
  const pinCorner = $derived(rail.edge === "right" ? "bottom-left" : rail.edge === "bottom" ? "top-right" : "bottom-right");
  // Panels beside the rail follow its edge (see the global rules at the end of the styles).
  $effect(() => {
    document.documentElement.dataset.rail = rail.edge;
  });

  /** Drag the grip: the rail jumps to whichever window edge the pointer is nearest. */
  let gripMoved = false;
  function gripDown(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture?.(e.pointerId);
    gripMoved = false;
    const move = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 8) gripMoved = true;
      if (!gripMoved) return;
      const d = { left: ev.clientX, right: innerWidth - ev.clientX, top: ev.clientY, bottom: innerHeight - ev.clientY };
      const edge = (Object.keys(d) as (keyof typeof d)[]).reduce((a, b) => (d[b] < d[a] ? b : a));
      if (edge !== rail.edge) setRail({ edge });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  /** Library brush open in the editor. */
  let editing = $state<string | null>(null);
  /** The rail: quick slots, plus the active brush when it is not one of them, so it stays one tap from the picker. */
  const slots = $derived(
    ((q) => (q.includes(brushes.active) ? q : [...q, brushes.active]))(brushes.quick.slice(0, railWide ? 12 : 6))
      .map((id) => brushes.find(id))
      .filter((b) => b !== undefined),
  );
  /** The size dot shows the ink as the page does, and flips its lightness where it would vanish against the toolbar. */
  /** Ink as the page shows it: dark pages flip dark ink to light. */
  const onPage = (c: string) => (theme.dark && library.prefs.darkPages ? flipInk(c) : c);
  const dotInk = $derived.by(() => {
    const c = s ? (theme.dark && library.prefs.darkPages ? flipInk(s.color) : s.color) : "#000000";
    const l = hsl(c)[2];
    return (theme.dark ? l < 0.45 : l > 0.8) ? flipInk(c) : c;
  });
  const sizeRange = $derived(brushes.def?.size ?? { min: 1, max: 40, default: 4 });
  const clampSize = (v: number) => Math.min(sizeRange.max, Math.max(sizeRange.min, v));

  // The engine draws with the active library brush; its size stays within the brush's range.
  $effect(() => {
    const def = brushes.def;
    if (!engine || !def) return;
    engine.set({ brush: $state.snapshot(def), size: Math.min(def.size.max, Math.max(def.size.min, engine.size)) });
  });
  $effect(() => {
    tabs.sameName = library.prefs.sameName;
    tabs.newKind = library.prefs.newKind;
  });
  // Import errors show where the user is: on the library, or on the open note.
  tabs.onerror = (msg) => {
    if (showLibrary || !tabs.active) library.error = msg;
    else tabs.active.error = msg;
  };
  // Dark theme: "None" pages show dark with flipped ink, the desk follows the theme.
  $effect(() => {
    const on = theme.dark && library.prefs.darkPages;
    const t = theme.tokens;
    engine?.setDarkPages(on, t.paper, t.desk);
  });
  // Remember where the open note is viewed, half a second after it stops moving.
  $effect(() => {
    if (!s?.view || !library.prefs.reopenPlace) return;
    const id = setTimeout(() => {
      const path = tabs.active?.path;
      if (engine && path) places().set(path, engine.view);
    }, 500);
    return () => clearTimeout(id);
  });
  // The Renderer setting: decide again, then draw on a fresh canvas (a canvas can't change context type).
  let canvasEpoch = $state(0);
  let attachCanvas: (c: HTMLCanvasElement) => () => void = () => () => {};
  let detachCanvas = () => {};
  async function swapCanvas() {
    if (!engine) return;
    detachCanvas();
    canvasEpoch++;
    await tick();
    engine.setCanvas(canvas);
    detachCanvas = attachCanvas(canvas);
  }
  let rendererPref = untrack(() => library.prefs.renderer);
  $effect(() => {
    const pref = library.prefs.renderer;
    if (pref === rendererPref) return;
    rendererPref = pref;
    void prepareGpu(pref).then((st) => {
      window.dispatchEvent(new CustomEvent("strata-gpu", { detail: st }));
      if (engine && engine.renderer.gpu.kind !== st.using) void swapCanvas();
    });
  });
  // Drawing options from the library's options menu.
  $effect(() => {
    setImageQuality(library.prefs.imageQuality);
    syncCacheCap();
    engine?.set({ penButton: library.prefs.penButton, maxFps: library.prefs.fps, overview: library.prefs.overview, fingerMode: library.prefs.finger, fingerHold: library.prefs.fingerHold, penGrace: library.prefs.penGrace, holdMs: library.prefs.shapeHold, shapesEditable: library.prefs.shapesEditable });
  });
  // Pen-down on the page closes the picker.
  $effect(() => {
    if (s?.drawing) {
      showBrushes = showLayers = showColors = showInsert = showLaser = false;
      wheel = null;
      const c = s.color;
      untrack(() => colors.pushRecent(c)); // recents are colours actually drawn with
    }
  });

  function tapSlot(id: string) {
    if (s && !brushTool(s.tool)) {
      engine?.set({ tool: "pen" });
      if (brushes.active === id) return;
    }
    showLayers = showColors = false;
    if (brushes.active === id) showBrushes = !showBrushes;
    else brushes.active = id;
  }

  async function startDeepLinks() {
    try {
      const { getCurrent, onOpenUrl } = await import("@tauri-apps/plugin-deep-link");
      const take = (urls: string[] | null) => {
        for (const u of urls ?? []) if (u.startsWith("strata://join#")) void joinLink(u.slice("strata://join#".length));
      };
      take(await getCurrent());
      await onOpenUrl(take);
    } catch {
      /* no deep links on this platform */
    }
  }

  function home() {
    showSettings = false;
    showPages = false;
    showLibrary = true;
    library.refresh();
  }

  function openNotes(paths: string[]) {
    showLibrary = false;
    tabs.openPaths(paths);
  }

  /** Android: MainActivity queues content:// URIs from "Open with" and "Share to" (see MainActivity.kt). */
  type Bridge = { take(): string };
  const takeIntents = () => {
    const b = (window as unknown as { StrataIntent?: Bridge }).StrataIntent;
    if (b) openNotes(JSON.parse(b.take()));
  };

  /** Recovered work and files the OS handed over always open; otherwise the start option decides. */
  async function startDocuments() {
    if (!native) {
      // Web app: what was open last time, else a blank note at once (nothing to wait for), then any
      // unsaved work a closed tab left behind.
      const last = canSave ? tabs.lastSession() : [];
      if (last.length) await tabs.openPaths(last);
      if (!tabs.list.length) tabs.newNote();
      if (canSave) await tabs.restoreRecovery();
      return;
    }
    await followNotesMove();
    await tabs.restoreRecovery();
    await tabs.openPaths(await startupPaths());
    takeIntents();
    if (tabs.list.length) return;
    const start = library.prefs.start;
    if (start === "resume") await tabs.openPaths(tabs.lastSession());
    else if (start === "new") tabs.newNote();
    if (!tabs.list.length) home();
  }

  /** The notes folder moved out of Documents at launch: tabs and the session follow, and the user is told once. */
  async function followNotesMove() {
    const m = await notesMoveResult().catch(() => null);
    if (!m || m.kind === "nothing") return;
    if (m.kind === "moved") tabs.retarget([[m.from, m.to]]);
    const body =
      m.kind === "moved"
        ? `Your notes moved from ${m.from} to ${m.to}, out of the OneDrive-synced Documents folder.`
        : `Strata wanted to move your notes out of Documents, but its new folder already has files in it. Your notes stay in ${m.kept}. You can pick a folder in Settings.`;
    tabs.ask = { title: m.kind === "moved" ? "Notes folder moved" : "Notes folder not moved", body, confirm: "OK", resolve: () => (tabs.ask = null) };
  }

  /** A tooltip's key hint, e.g. " (Ctrl+Z)". */
  const hint = (id: string) => (keysOf(id)[0] ? ` (${keysOf(id)[0]})` : "");
  /** The brush to return to when E toggles the eraser off. */
  let beforeEraser: string | null = null;
  function toggleEraser() {
    const def = brushes.def;
    if (def?.eraser && beforeEraser) return void (brushes.active = beforeEraser);
    const eraser = slots.find((b) => b.def.eraser) ?? brushes.sets.flatMap((x) => x.brushes).find((b) => b.def.eraser);
    if (!eraser) return;
    beforeEraser = brushes.active;
    engine?.set({ tool: "pen" });
    brushes.active = eraser.id;
  }

  /** The app's keyboard commands; chords are remappable in Library options. */
  function registerCommands(): () => void {
    const canvas = () => !!engine && !showLibrary && !history;
    const sel = () => canvas() && !!engine!.state.selection;
    const t = () => tabs.active;
    const list: Command[] = [
      { id: "undo", label: "Undo", keys: ["Ctrl+Z"], when: canvas, run: () => engine!.undo() },
      { id: "redo", label: "Redo", keys: ["Ctrl+Shift+Z", "Ctrl+Y"], when: canvas, run: () => engine!.redo() },
      { id: "reset-view", label: "Reset view", keys: ["Ctrl+0"], when: canvas, run: () => engine!.resetView() },
      ...[1, 2, 3, 4, 5, 6].map((n) => ({
        id: `slot-${n}`,
        label: `Quick slot ${n}`,
        keys: [String(n)],
        when: () => canvas() && !!brushes.quick[n - 1],
        run: () => {
          engine!.set({ tool: "pen" });
          brushes.active = brushes.quick[n - 1];
        },
      })),
      { id: "eraser", label: "Eraser", keys: ["E"], when: canvas, run: toggleEraser },
      { id: "lasso", label: "Lasso", keys: ["L"], when: canvas, run: () => engine!.set({ tool: engine!.tool === "lasso" ? "pen" : "lasso" }) },
      { id: "laser", label: "Laser pointer", keys: ["P"], when: canvas, run: () => engine!.set({ tool: engine!.tool === "laser" ? "pen" : "laser" }) },
      { id: "textbox", label: "Text box", keys: ["T"], when: canvas, run: () => engine!.set({ tool: engine!.tool === "textbox" ? "pen" : "textbox" }) },
      { id: "text", label: "Select text", keys: ["T"], when: canvas, run: () => engine!.set({ tool: engine!.tool === "text" ? "pen" : "text" }) },
      { id: "size-down", label: "Smaller brush", keys: ["["], when: canvas, run: () => engine!.set({ size: clampSize(engine!.size - 1) }) },
      { id: "size-up", label: "Bigger brush", keys: ["]"], when: canvas, run: () => engine!.set({ size: clampSize(engine!.size + 1) }) },
      { id: "settings", label: "Settings", keys: ["Ctrl+,"], run: () => (showSettings = !showSettings) },
      { id: "export", label: "Export…", keys: ["Ctrl+E"], when: () => !!tabs.active, run: () => (exporting = []) },
      { id: "layers", label: "Layers", keys: ["Ctrl+Shift+L"], when: canvas, run: () => ((showLayers = !showLayers), (showBrushes = false)) },
      { id: "delete-selection", label: "Delete selection", keys: ["Delete", "Backspace"], when: sel, run: () => engine!.selectionAction({ kind: "delete" }) },
      { id: "duplicate-selection", label: "Duplicate selection", keys: ["Ctrl+D"], when: sel, run: () => engine!.selectionAction({ kind: "duplicate" }) },
      {
        id: "deselect",
        label: "Deselect",
        keys: ["Escape"],
        when: () => canvas() && !!(engine!.state.selection || engine!.state.shape),
        run: () => (engine!.state.shape ? engine!.editShape(null) : engine!.select(null)),
      },
      { id: "next-page", label: "Next page", keys: ["PageDown"], when: canvas, run: () => engine!.goToPage(engine!.state.page + 1) },
      { id: "prev-page", label: "Previous page", keys: ["PageUp"], when: canvas, run: () => engine!.goToPage(engine!.state.page - 1) },
      { id: "new-note", label: "New note", keys: ["Ctrl+N"], run: () => (tabs.newNote(), (showLibrary = false)) },
      { id: "join", label: "Join a shared note…", keys: [], run: () => (joinAsk = true) },
      {
        id: "new-note-other",
        label: library.prefs.newKind === "canvas" ? "New Pages note" : "New Canvas note",
        keys: ["Ctrl+Shift+N"],
        run: () => (tabs.newNote(null, library.prefs.newKind === "canvas" ? "pages" : "canvas"), (showLibrary = false)),
      },
      ...(canSave ? [{ id: "open", label: "Open", keys: ["Ctrl+O"], run: () => tabs.openWithDialog() }] : []),
      { id: "save", label: "Save", keys: ["Ctrl+S"], when: () => !!t(), run: () => tabs.save(t()!, false) },
      { id: "save-as", label: "Save as", keys: ["Ctrl+Shift+S"], when: () => !!t(), run: () => tabs.save(t()!, true) },
      { id: "close-tab", label: "Close tab", keys: ["Ctrl+W"], when: () => !!t(), run: () => tabs.close(t()!) },
      { id: "next-tab", label: "Next tab", keys: ["Ctrl+Tab"], run: () => tabs.cycle(1) },
      { id: "prev-tab", label: "Previous tab", keys: ["Ctrl+Shift+Tab"], run: () => tabs.cycle(-1) },
      { id: "hud", label: "Performance overlay", keys: ["F3"], run: () => (hud = !hud) },
      { id: "history", label: "Revision history…", keys: ["Ctrl+H"], when: () => !!engine && !showLibrary && hasHistory(), run: () => ((showPages = false), (history = !history)) },
      {
        id: "tool-wheel",
        label: "Tool wheel",
        keys: ["Tab"],
        // Only from the page itself, so Tab still moves focus through the controls.
        when: () => canvas() && (document.activeElement === document.body || document.activeElement?.tagName === "CANVAS"),
        run: () => (wheel ? (wheel = null) : openWheel(lastPointer?.x ?? innerWidth / 2, lastPointer?.y ?? innerHeight / 2, true)),
      },
    ];
    const offs = list.map(registerCommand);
    return () => offs.forEach((off) => off());
  }

  onMount(() => {
    try {
      engine = new InkEngine(canvas, (st) => {
        s = st;
        if (!st.drawing) {
          tabs.flushRemote(); // other devices' ink waits for pen-up
          collab?.flush();
        }
      });
      tabs.busy = () => !!engine?.state.drawing;
      tabs.onActivate = (next, prev) => {
        if (prev) prev.view = engine!.view;
        engine!.load(next.doc, next.view ?? (library.prefs.reopenPlace && next.path ? places().get(next.path) : null));
        showPages = false;
      };
      // The last tab closed: back to the library, with a throwaway page behind it.
      tabs.onEmpty = () => {
        engine!.load(NoteDoc.create());
        home();
      };
      tabs.onClosed = (t) => {
        collab?.close(t);
        guests.get(t.id)?.leave();
        guests.delete(t.id);
      };
      engine.onLive = (p) => presence?.pointer(p);
      engine.onGpuFail = () => {
        dropWebGpu("the graphics device was lost");
        window.dispatchEvent(new CustomEvent("strata-gpu"));
        void swapCanvas();
      };
      // "Draw until a pen is used": a pen seen once on this device counts from then on, so a note
      // opened later doesn't take a finger as ink before the pen touches it again.
      engine.penSeen = library.prefs.penSeen;
      engine.onPenSeen = () => library.setPref("penSeen", true);
      // Pointing changes nothing in the note: anyone in it may use the laser.
      engine.allow = (t) => t === "laser" || can(t === "eraser" ? "eraser" : brushTool(t) ? "pen" : (t as ToolId));
      if (solo) {
        attachGuest(solo, "Shared note");
      } else {
        startDocuments();
        void plugins.load();
        void startCollab();
        // Turned on from off, the module still has to load.
        window.addEventListener(COLLAB_PREFS, () => (collab ? collab.apply(tabs.list.filter((t) => !t.guest)) : void startCollab()));
        void startSync({ remote: (p, u, d) => tabs.onRemote(p, u, d), keys: () => void collab?.learn(tabs.list.filter((t) => !t.guest)), changed: () => void library.refresh(), moved: (from, to, title) => tabs.retarget([[from, to]], title), notice: (text) => say(text, 10_000) });
        window.addEventListener(NOTES_MOVED, (e) => tabs.retarget([(e as CustomEvent<[string, string]>).detail]));
        if (native) void startDeepLinks();
      }
      const saved = savedPressure();
      if (saved) engine.set({ pressure: saved });
      s = engine.state;
      // Exposed once the brush library is in, so scripts never race its first brush.
      brushes.load().then(() => Object.assign(window, { __strata: engine, __strataTabs: tabs, __strataLibrary: library, __strataBrushes: brushes, __strataGpu: { status: gpuStatus, compare: compareBackends } })); // smoke tests and scripts/
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const unregister = registerCommands();
    if (!native) {
      watchWebUpdates();
      setBeforeReload(() => tabs.closeAll());
    }
    // Safari ignores user-scalable=no: without this, a pinch outside the canvas zooms the whole app.
    const noZoom = (e: Event) => e.preventDefault();
    if (!native) for (const t of ["gesturestart", "gesturechange"]) document.addEventListener(t, noZoom);
    // Tool wheel triggers: finger hold (engine), right-click, and the pen's button pressed while hovering.
    if (engine) {
      engine.onHold = (x, y) => {
        const r = canvas.getBoundingClientRect();
        openWheel(x + r.left, y + r.top); // only when the finger-hold setting is "wheel"
      };
    }
    const onContext = (e: MouseEvent) => {
      // A pen's barrel press can arrive as a right-click too; the hover trigger owns pens.
      if (library.prefs.wheelRightClick && (e as PointerEvent).pointerType !== "pen") openWheel(e.clientX, e.clientY);
    };
    let penButtons = 0;
    const onHover = (e: PointerEvent) => {
      lastPointer = { x: e.clientX, y: e.clientY };
      if (e.pointerType !== "pen") return;
      if (!rawHover) placeRing(e);
      if (!library.prefs.penSeen) {
        library.setPref("penSeen", true); // a hovering pen counts too
        if (engine) engine.penSeen = true;
      }
      if (hoverPress(penButtons, e)) {
        if (!library.prefs.hoverButtonSeen) library.setPref("hoverButtonSeen", true);
        if (wheel) wheel = null; // a second press closes it
        else if (library.prefs.wheelPenHover) openWheel(e.clientX, e.clientY);
      }
      penButtons = e.buttons;
    };
    const offPen = () => (penIn = false);
    // Android: MainActivity reports the S Pen's side button pressed while hovering (the page can't see it).
    const onPenButton = (e: Event) => {
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail;
      if (wheel) wheel = null; // a second click closes it
      else if (library.prefs.wheelPenHover) openWheel(x, y);
    };
    window.addEventListener("strata-pen-button", onPenButton);
    // pointerrawupdate arrives as the input does, ahead of the frame-aligned pointermove.
    const rawHover = "onpointerrawupdate" in window;
    attachCanvas = (c) => {
      c.addEventListener("contextmenu", onContext);
      c.addEventListener("pointermove", onHover);
      if (rawHover) c.addEventListener("pointerrawupdate" as "pointermove", placeRing);
      c.addEventListener("pointerdown", offPen);
      c.addEventListener("pointerleave", offPen);
      return () => {
        c.removeEventListener("contextmenu", onContext);
        c.removeEventListener("pointermove", onHover);
        if (rawHover) c.removeEventListener("pointerrawupdate" as "pointermove", placeRing);
        c.removeEventListener("pointerdown", offPen);
        c.removeEventListener("pointerleave", offPen);
      };
    };
    detachCanvas = attachCanvas(canvas);
    const onKey = (e: KeyboardEvent) => void dispatch(e);
    window.addEventListener("keydown", onKey);
    window.addEventListener("strata-intent", takeIntents);
    const unlisten = native ? listen<string[]>("open-paths", (e) => openNotes(e.payload)) : null;
    // Closing the window settles each tab like closing it would; Cancel on any keeps the window.
    const unclose = native
      ? getCurrentWindow().onCloseRequested(async (e) => {
          e.preventDefault();
          if (!(await tabs.closeAll())) return;
          // A downloaded update installs on quit (the installer exits the app); otherwise just close.
          if (updates?.state.kind === "ready" && !ANDROID) await updates.install();
          await getCurrentWindow().destroy();
        })
      : null;
    const updates = native && !solo ? updatesFor({ get: () => library.prefs.updates, set: (p) => library.setPref("updates", p) }) : null;
    const stopUpdates = updates?.start();
    const timer = setInterval(() => engine && hud && (lat = engine.latency.stats()), 500);
    // A guest's work reaches the note only through a member; warn before leaving with some unconfirmed.
    const onUnload = (e: BeforeUnloadEvent) => {
      if ([...guests.values()].some((g) => g.behind && g.state === "live")) e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("keydown", onKey);
      for (const t of ["gesturestart", "gesturechange"]) document.removeEventListener(t, noZoom);
      unregister();
      detachCanvas();
      window.removeEventListener("strata-intent", takeIntents);
      window.removeEventListener("strata-pen-button", onPenButton);
      unlisten?.then((f) => f());
      unclose?.then((f) => f());
      stopUpdates?.();
      clearInterval(timer);
      engine?.destroy();
    };
  });

  const zoom = $derived(s ? Math.round(s.view.scale * 100) : 100);
  const degrees = $derived(s ? Math.round((s.view.angle * 180) / Math.PI) : 0);
</script>

<svelte:document onpaste={onPaste} />
{#key canvasEpoch}
  <canvas
    bind:this={canvas}
    class="ink"
    data-testid="canvas"
    ondragover={(e) => e.dataTransfer?.types.includes("Files") && e.preventDefault()}
    ondrop={onDrop}
    class:pen-hover={penRing && penIn}
    class:behind={showLibrary}
  ></canvas>
{/key}
{#if penRing && s}
  <!-- The hovering pen shows the brush's full-pressure width at this zoom. -->
  <div class="pen-ring" bind:this={ringEl} hidden={!penIn} style:--d="{Math.max(s.size * s.view.scale, 3)}px"></div>
{/if}
{#if engine && s}
  <div class="cursors">
    <LaserLayer {engine} {presence} />
    {#if presence}<CollabCursors {presence} {engine} view={s.view} />{/if}
  </div>
{/if}
{#if webUpdate.ready}
  <div class="web-update" role="status">
    <span>A new version of Strata is ready</span>
    <button onclick={reloadApp}>Reload</button>
  </div>
{/if}
{#if s && !showLibrary && (library.prefs.eraserButton === "show" || (library.prefs.eraserButton === "auto" && !native && matchMedia("(pointer: coarse)").matches))}
  <FloatingEraser on={!!brushes.def?.eraser && brushTool(s.tool)} ontoggle={toggleEraser} />
{/if}

<div class="ui" style:zoom={uiScale} style:--ui={uiScale} style:--rail={RAIL_SCALE} style:--rail-extra={railWide ? "52px" : "0px"}>
<CloseDialog {tabs} />
<PasswordDialog {tabs} />
<PdfSaveDialog ask={tabs.pdfAsk} />
{#if history && tabs.active && engine}
  {#key tabs.active.id}
    <RevisionBrowser
      {tabs}
      tab={tabs.active}
      {engine}
      taken={(p) => !!library.data?.notes.some((n) => n.path === p) || tabs.list.some((t) => t.path === p)}
      onclose={() => (history = false)}
    />
  {/key}
{/if}
{#if sharing && collab && tabs.active}
  <ShareSheet store={collab} tab={tabs.active} onclose={() => (sharing = false)} />
{/if}
{#if exporting && tabs.active && engine}
  <ExportSheet {tabs} tab={tabs.active} current={engine.state.page} selection={exporting} onclose={() => (exporting = null)} />
{/if}
<AskDialog ask={tabs.ask} />
{#if showShortcuts}
  <ShortcutsPanel onclose={() => (showShortcuts = false)} />
{/if}

{#if s && tabs.active && !showLibrary && !library.prefs.toured && !navigator.webdriver}
  <Tour ondone={() => library.setPref("toured", true)} />
{/if}

{#if pluginNotice}
  <div class="plugin-notice" role="status">{pluginNotice}</div>
{/if}
{#if joinAsk}
  <JoinDialog onjoin={joinFrom} onclose={() => (joinAsk = false)} />
{/if}

{#if showLibrary}
  <Library
    store={library}
    {tabs}
    onopen={openNotes}
    onnew={(folder, kind) => ((showLibrary = false), tabs.newNote(folder, kind))}
    onback={tabs.list.length ? () => (showLibrary = false) : undefined}
    onjoin={solo ? undefined : () => (joinAsk = true)}
    onshortcuts={() => (showShortcuts = true)}
  />
{/if}

{#if native && !solo && !library.prefs.welcomed}
  <Welcome
    onskip={() => library.setPref("welcomed", true)}
    onimport={async () => {
      const picked = await tabs.openWithDialog();
      if (picked) library.setPref("welcomed", true);
      return picked;
    }}
  />
{/if}

{#if error}
  <p class="error" role="alert">Drawing needs WebGL2, which this device didn't provide ({error}).</p>
{/if}

{#if s && engine}
  <div class="chrome dim-{library.prefs.dim}" class:drawing={s.drawing} bind:this={chromeEl}>
    {#if !solo}<TabStrip {tabs} onhome={home} />{/if}
    {#if guest}
      <div class="guest" role="status">
        {#if guest.state === "waiting" || guest.state === "loading"}
          <span>Waiting for someone with the note to come online</span>
        {:else if guest.state === "ended" || guest.state === "invalid"}
          <span>{guest.state === "invalid" ? "This invite link isn't valid" : guest.ended}</span>
        {:else}
          <span>{guest.role === "view" ? "Viewing" : "Editing"} a shared note{guest.saved ? `, saved by ${guest.saved}` : ""}</span>
        {/if}
        {#if guestNotice}<span class="notice">{guestNotice}</span>{/if}
        {#if guest.invite?.save && guest.state === "live"}<button onclick={saveGuestCopy}>Save a copy</button>{/if}
      </div>
    {/if}
    {#if railAway}
      <!-- The strip along the hidden toolbar's edge: hover a pen or mouse over it, or tap it. -->
      <div class="rail-edge" data-edge={rail.edge} role="presentation" onpointerenter={() => peek()} onpointerdown={(e) => (e.preventDefault(), peek())}></div>
    {/if}
    <nav
      class="rail"
      class:wide={railWide}
      class:collapsed={railFolded}
      class:away={railAway}
      inert={railAway}
      hidden={library.prefs.railHidden}
      data-edge={rail.edge}
      aria-label="Tools"
      onpointerdown={() => railPeek && peek()}
      onpointerenter={() => railPeek && clearTimeout(peekTimer)}
      onpointerleave={(e) => railPeek && e.pointerType !== "touch" && peek(1200)}
    >
      {#if railFolded}
        {@const b = brushes.find(brushes.active)}
        {#if b && can("pen")}
          <button class="tool" aria-pressed={brushTool(s.tool)} aria-label={b.def.name} title={b.def.name} onclick={() => tapSlot(b.id)}>
            <BrushIcon kind={brushKind(b.def, b.base ?? undefined)} color={onPage(s.color)} active={brushTool(s.tool)} />
          </button>
        {/if}
        <button class="tool chev" aria-label="Expand the toolbar" title="Expand the toolbar" onclick={() => setRail({ collapsed: false })}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </button>
      {:else}
      <div class="group" role="group" aria-label="Brushes">
        {#each can("pen") ? slots : [] as b (b.id)}
          <button
            class="tool"
            aria-pressed={brushes.active === b.id && brushTool(s.tool)}
            aria-expanded={brushes.active === b.id ? showBrushes : undefined}
            aria-label={b.def.name}
            title={brushes.active === b.id ? `${b.def.name}: tap again for all brushes` : b.def.name}
            onclick={() => tapSlot(b.id)}
          >
            <BrushIcon kind={brushKind(b.def, b.base ?? undefined)} color={onPage(brushes.active === b.id ? s.color : slotColor(b))} active={brushes.active === b.id && brushTool(s.tool)} />
          </button>
        {/each}
        {#if can("lasso")}
        <button
          class="tool"
          aria-pressed={s.tool === "lasso"}
          aria-label="Lasso"
          title="Lasso: select, move, scale, rotate{hint('lasso')}"
          onclick={() => engine?.set({ tool: s?.tool === "lasso" ? "pen" : "lasso" })}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 5c-5 0-8 2.2-8 5s3 5 8 5 8-2.2 8-5-3-5-8-5Z" stroke-dasharray="3 2.5" /><path d="M8 14.5c-1 1.5-1 3 .5 4.5" /></svg>
        </button>
        {/if}
        <button
          class="tool"
          aria-pressed={s.tool === "laser"}
          aria-expanded={s.tool === "laser" ? showLaser : undefined}
          aria-label="Laser pointer"
          title="Laser pointer: marks that fade away; tap again for styles{hint('laser')}"
          onclick={tapLaser}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 20 13 11" /><path d="m11 13 2-2" stroke-width="3" /><circle cx="17" cy="7" r="2.2" /><path d="M17 2.5v1.3M17 10.2v1.3M21.5 7h-1.3M13.8 7h-1.3M20.2 3.8l-.9.9M14.7 9.3l-.9.9M20.2 10.2l-.9-.9M14.7 4.7l-.9-.9" /></svg>
        </button>
        {#if can("textbox")}
        <button
          class="tool"
          aria-pressed={s.tool === "textbox"}
          aria-label="Text box"
          title="Text box: tap to type, drag to set the width{hint('textbox')}"
          onclick={() => engine?.set({ tool: s?.tool === "textbox" ? "pen" : "textbox" })}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 7V5h16v2M12 5v14M9 19h6" /></svg>
        </button>
        {/if}
        {#if can("insert") || can("sticky")}
        <button
          class="tool"
          aria-expanded={showInsert}
          aria-label="Insert"
          title="Insert an image or a sticky note"
          onclick={() => {
            showInsert = !showInsert;
            showBrushes = showLayers = showColors = false;
          }}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM12 8v8M8 12h8" /></svg>
        </button>
        {/if}
        {#if hasPdf && can("text")}
          <button
            class="tool"
            aria-pressed={s.tool === "text"}
            aria-label="Select text"
            title="Select text: copy or highlight{hint('text')}"
            onclick={() => engine?.set({ tool: s?.tool === "text" ? "pen" : "text" })}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 6h10M10 6v12M17 5v14M15 5h4M15 19h4" /></svg>
          </button>
          {#if can("insert")}
          <button class="tool" aria-label="Signature" title="Sign: place a saved signature or make one" onclick={() => (showSignature = true)}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 16c2-6 4-9 5-7s-3 8-1 8 3-5 5-5-1 4 1 4 3-2 4-3M3 20h18" /></svg>
          </button>
          {/if}
          {#if can("redact")}
          <button
            class="tool"
            aria-pressed={s.tool === "redact"}
            aria-label="Redaction marker"
            title="Redaction marker: black out, then save with Flatten & redact"
            onclick={() => engine?.set({ tool: s?.tool === "redact" ? "pen" : "redact" })}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 9h16v6H4z" fill="currentColor" /><path d="M4 5h9M4 19h12" /></svg>
          </button>
          {/if}
        {/if}
      </div>

      <div class="swatches" role="group" aria-label="Ink colour">
        <button
          class="swatch more current"
          style:--ink={s.color}
          aria-pressed={!INKS.some(([h]) => h === s?.color)}
          aria-expanded={showColors}
          aria-label="Current ink, more colours"
          title="Current ink: tap for more colours"
          onclick={() => {
            showColors = !showColors;
            showBrushes = showLayers = false;
          }}
        ></button>
        {#each railWide ? [...INKS, ...colors.wheelPalette().colors.filter((c) => !INKS.some(([h]) => h === c)).slice(0, 6).map((c) => [c, c] as const)] : INKS as [hex, name] (hex)}
          <button
            class="swatch"
            style:--ink={hex}
            aria-pressed={s.color === hex}
            aria-label={name}
            title={name}
            onclick={() => engine?.set({ color: hex })}
          ></button>
        {/each}
      </div>

      <div class="sliders">
        <span
          class="dot"
          style:--d="{Math.min((s.size * s.view.scale) / (uiScale * RAIL_SCALE), 28)}px"
          style:--ink={dotInk}
          style:--a={s.opacity}
        ></span>
        <input
          type="range"
          use:precise
          min={sizeRange.min}
          max={sizeRange.max}
          step="0.01"
          value={s.size}
          aria-label="Brush size"
          aria-valuetext={sizeLabel(s.size)}
          title="Size {sizeLabel(s.size)}"
          style:--p="{((s.size - sizeRange.min) / (sizeRange.max - sizeRange.min || 1)) * 100}%"
          oninput={(e) => engine?.set({ size: snapSize(+e.currentTarget.value, sizeRange.min, sizeRange.max) })}
        />
        <input
          type="range"
          use:precise
          min="5"
          max="100"
          step="1"
          value={Math.round(s.opacity * 100)}
          aria-label="Opacity"
          aria-valuetext="{Math.round(s.opacity * 100)}%"
          title="Opacity {Math.round(s.opacity * 100)}%"
          style:--p="{((Math.round(s.opacity * 100) - 5) / 95) * 100}%"
          oninput={(e) => engine?.set({ opacity: +e.currentTarget.value / 100 })}
        />
        <!-- Under each slider, its value: size in mm, opacity in percent. -->
        <output class="num" title="Size in mm">{sizeLabel(s.size, false)}</output>
        <output class="num" title="Opacity">{Math.round(s.opacity * 100)}%</output>
      </div>

      <button
        class="tool layers"
        class:flash={s.blocked}
        aria-expanded={showLayers}
        aria-label="Layers, {s.layers.length}"
        title={s.blocked ? `That layer is ${s.blocked}` : "Layers"}
        onclick={() => {
          showLayers = !showLayers;
          showBrushes = showColors = showInsert = false;
        }}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          {#if s.blocked === "locked"}<rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />
          {:else if s.blocked === "hidden"}<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><path d="M4 20 20 4" />
          {:else}<path d="m12 4 8 4-8 4-8-4 8-4Z M4 12l8 4 8-4 M4 16l8 4 8-4" />{/if}
        </svg>
        {#if s.layers.length > 1}<span class="badge" aria-hidden="true">{s.layers.length}</span>{/if}
      </button>


      <div class="ends">
        <button
          class="tool grip"
          aria-label="Collapse the toolbar"
          title="Tap to collapse, drag to dock on another edge"
          onpointerdown={gripDown}
          onclick={() => !gripMoved && (library.prefs.railAuto ? (railPeek = false) : setRail({ collapsed: true }))}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" /></svg>
        </button>
      </div>
      {/if}
    </nav>
    {#if !railFolded && !railAway && !library.prefs.railHidden}
      <div
        class="rail-size"
        data-edge={rail.edge}
        role="slider"
        tabindex="0"
        aria-label="Toolbar size"
        aria-valuemin={RAIL_MIN * 100}
        aria-valuemax={RAIL_MAX * 100}
        aria-valuenow={Math.round(railScale * 100)}
        aria-valuetext="{Math.round(railScale * 100)}%"
        title="Drag to resize the toolbar"
        onpointerdown={resizeDown}
        onkeydown={resizeKey}
      ></div>
    {/if}

    <div class="history" role="group" aria-label="History">
      {#if collab && collab.mode === "host" && tabs.active?.kind === "note"}
        <button class="tool" aria-label="Share" title="Share" aria-expanded={sharing} onclick={() => (sharing = true)}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M8 6a3 3 0 1 1 0 6 3 3 0 1 1 0-6Z" /><path d="M3 19a5 5 0 0 1 10 0" /><path d="M16 8v6M13 11h6" /></svg>
        </button>
      {/if}
      {#if !solo}
      <button
        class="tool"
      aria-label="Settings"
        title="Settings{hint('settings')}"
        aria-expanded={showSettings}
        onclick={() => (showSettings = !showSettings)}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><path d="M16 5a2 2 0 1 1 0 4 2 2 0 1 1 0-4ZM10 15a2 2 0 1 1 0 4 2 2 0 1 1 0-4Z" /></svg>
      </button>
      {/if}
      <button
        class="tool"
        aria-label="Fingers draw"
        aria-pressed={fingersDraw}
        title={fingersDraw ? "Fingers draw: tap so they pan and zoom" : "Fingers pan and zoom: tap so they draw"}
        onclick={() => library.setPref("finger", fingersDraw ? "navigate" : "draw")}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V10m0-1.5a1.5 1.5 0 0 1 3 0V11m0-1a1.5 1.5 0 0 1 3 0v4.5a6.5 6.5 0 0 1-6.5 6.5H11a5 5 0 0 1-4-2l-2.6-3.6a1.4 1.4 0 0 1 2.2-1.8L9 15" />
          {#if fingersDraw}<path d="M2 4.5c1.5-1.5 2.5 1.5 4 0" />{/if}
        </svg>
      </button>
      <span class="sep" aria-hidden="true"></span>
      <button class="tool" aria-label="Undo" title="Undo{hint('undo')}" disabled={!s.canUndo} onclick={() => engine?.undo()}>
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9 14 4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3" /></svg>
      </button>
      <button class="tool" aria-label="Redo" title="Redo{hint('redo')}" disabled={!s.canRedo} onclick={() => engine?.redo()}>
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="m15 14 5-5-5-5 M20 9H10a6 6 0 0 0 0 12h3" /></svg>
      </button>
    </div>

    {#if collab && tabs.active}
      <div class="presence">
        <PresenceBar store={collab} tab={tabs.active} />
      </div>
    {/if}
    <div class="corner" class:joined={!s.fitted}>
      {#if s.scrub !== null}
        <output class="view" aria-live="polite">
          {s.scrub < 0 ? `Undo ${-s.scrub}` : s.scrub > 0 ? `Redo ${s.scrub}` : "Drag left to undo, right to redo"}
        </output>
      {/if}
      {#if !s.fitted}
        <button class="view" title="Reset view{hint('reset-view')}" onclick={() => engine?.resetView()}>
          <span>{zoom}%</span>{#if degrees !== 0}<span>{degrees}°</span>{/if}
          <span class="sr">Reset view</span>
        </button>
      {/if}
      <button class="view" title="Pages and page setup" disabled={!can("pages")} onclick={() => (showPages = true)}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 4h9a2 2 0 0 1 2 2v12M5 7h9a1 1 0 0 1 1 1v12H6a1 1 0 0 1-1-1V7Z" /></svg>
        <span>{s.page + 1} / {s.pages}</span>
        <span class="sr">pages, open the page manager</span>
      </button>
    </div>
  </div>

{/if}
</div>

{#if s && engine}
  <ShapeHandles {engine} {s} />
  <PageGaps {engine} {s} />
  <SelectionOverlay
    {engine}
    {s}
    color={s.color}
    brush={brushes.def ?? null}
    ontoimage={() => {
      const tab = tabs.active;
      if (tab) engine?.toImage(tab.files).catch((e) => (tab.error = `Couldn't convert to an image: ${e}`));
    }}
  />
  <FormLayer {engine} {s} />
  <TextLayer {engine} {s} />
  {#if showSignature}<SignaturePad {engine} color={s.color} onclose={() => (showSignature = false)} />{/if}
{/if}

<div class="ui" style:zoom={uiScale} style:--ui={uiScale} style:--rail={RAIL_SCALE} style:--rail-extra={railWide ? "52px" : "0px"}>
{#if s && engine}

  {#if showBrushes && s}
    <BrushPicker
      lib={brushes}
      color={s.color}
      size={s.size}
      pressure={s.pressure}
      onclose={() => (showBrushes = false)}
      onedit={(id) => {
        editing = id;
        showBrushes = false;
      }}
    />
  {/if}
  {#if s && engine && (wheel || library.prefs.wheelPinned)}
    {#each [wheel ? { ...wheel, pinned: false } : null, library.prefs.wheelPinned ? { x: 0, y: 0, pinned: true } : null].filter((w) => w !== null) as w (w.pinned)}
      <ToolWheel
        {engine}
        {s}
        {brushes}
        {colors}
        x={w.x}
        y={w.y}
        pinned={w.pinned}
        keyboard={!w.pinned && !!wheel?.keyboard}
        zoom={uiScale}
        corner={pinCorner}
        {sizeRange}
        ink={dotInk}
        {onPage}
        oneraser={toggleEraser}
        onmore={() => {
          wheel = null;
          showColors = true;
        }}
        onclose={() => (wheel = null)}
      />
    {/each}
  {/if}
  {#if showColors && s}
    <ColorPicker color={s.color} {colors} onpick={(hex) => engine?.set({ color: hex })} onclose={() => (showColors = false)} />
  {/if}
  {#if showSettings}
    <!-- Settings open over the note, opposite the toolbar, so changes show on the page as they're made. -->
    <div
      class="settings-sheet"
      use:fit
      use:keepScroll={"settings"}
      class:left={rail.edge === "right"}
      style:zoom={holdZoom(library.prefs.uiScale ?? 1)}
      role="dialog"
      tabindex="-1"
      aria-label="Settings"
      onkeydown={(e) => e.key === "Escape" && (e.stopPropagation(), (showSettings = false))}
    >
      <header>
        <h2>Settings</h2>
        <button class="tool" aria-label="Close settings" onclick={() => (showSettings = false)}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <Settings store={library} hold={false} pressure={s ? { spec: s.pressure, onchange: setPressure, listen: (fn) => engine && (engine.onPressure = fn) } : undefined} onshortcuts={() => ((showSettings = false), (showShortcuts = true))} onwelcome={() => ((showSettings = false), (showLibrary = true), library.setPref("welcomed", false))} />
    </div>
  {/if}
  {#if showLayers && s}
    <LayersPanel {engine} {s} onclose={() => (showLayers = false)} />
  {/if}
  {#if s?.editing && engine}
    {#key `${s.editing.page}:${s.editing.id ?? "new"}:${s.editing.box.x},${s.editing.box.y}`}
      <TextEditor {engine} editing={s.editing} view={s.view} color={s.color} />
    {/key}
  {/if}
  {#if s?.cropping && engine}
    <CropHandles {engine} page={s.cropping.page} item={s.cropping.item} view={s.view} />
  {/if}
  {#if showLaser && s?.tool === "laser"}
    <LaserMenu
      style={laserPrefs.style}
      look={laserPrefs.look}
      onlook={(l) => (laserPrefs.look = l)}
      color={laserPrefs.color}
      onstyle={(v) => ((laserPrefs.style = v), (showLaser = false))}
      oncolor={(c) => (laserPrefs.color = c)}
      onclose={() => (showLaser = false)}
    />
  {/if}
  {#if pluginPanel && engine && s && !showLibrary && !history && !guest && plugins.commands().some((c) => c.plugin === pluginPanel?.plugin)}
    {#key pluginPanel}
      <PluginPanel
        {engine}
        command={pluginPanel}
        files={() => tabs.active?.files}
        onrun={(o) => runPluginCommand(pluginPanel!, o)}
        onsay={say}
        onclose={() => (pluginPanel = null)}
      />
    {/key}
  {/if}
  {#if showInsert && s}
    <InsertMenu
      onimages={can("insert") ? (files) => ((showInsert = false), addImages(files)) : undefined}
      onsticky={can("sticky") ? (color) => ((showInsert = false), engine?.addSticky(color)) : undefined}
      commands={guest ? [] : plugins.commands()}
      oncommand={openPlugin}
      onclose={() => (showInsert = false)}
    />
  {/if}
  {#if editing && s}
    <BrushEditor lib={brushes} id={editing} color={s.color} pressure={s.pressure} onclose={() => (editing = null)} />
  {/if}

  {#if showPages && tabs.active}
    {#key tabs.active.id}
      <PageManager
        {engine}
        {tabs}
        notes={library.data?.notes ?? []}
        onclose={() => (showPages = false)}
        onexport={(p) => ((showPages = false), (exporting = p))}
        onhistory={hasHistory() ? () => ((showPages = false), (history = true)) : undefined}
        darkPages={library.prefs.darkPages}
        ondarkpages={(on) => library.setPref("darkPages", on)}
        arrange={library.prefs.arrange}
        onarrange={(a) => library.setPref("arrange", a)}
      />
    {/key}
  {/if}

  {#if hud}
    <output class="hud" data-testid="hud">
      Input to GPU submit, last {lat.n} frames: median {lat.p50.toFixed(1)} ms, p95 {lat.p95.toFixed(1)} ms, worst
      {lat.max.toFixed(1)} ms. Low-latency canvas {s.desynchronized ? "on" : "off"}. {s.strokes} strokes.
    </output>
  {/if}
{/if}
</div>


<style>
  /* The note comes up out of the library, and sinks back when the library opens. */
  /* Never transform the canvas: its measured box would include it, and the pen would land off the mark. */
  .ink {
    transition: opacity 200ms var(--ease);
  }
  .ink.behind {
    opacity: 0;
  }
  @media (prefers-reduced-motion: reduce) {
    .ink {
      transition: none;
    }
  }
  :global(:root) {
    --paper: #f6f7f4;
    --graphite: #22282a;
    --slate: #5b6568;
    --film: rgb(233 237 235 / 0.86);
    --rule: #d3d9d7;
    --strata: #1f6e78;
    --on-strata: #ffffff;
    --danger: #a93a2a;
    --surface: #ffffff;
    --desk: #e3e7e4;
    --shade-rgb: 34 40 42;
    --strata-rgb: 31 110 120;
    --shadow: 0 6px 24px rgb(var(--shade-rgb) / 0.12);
    /* Motion: one curve, two durations (feedback, things that enter). */
    --ease: cubic-bezier(0.2, 0.7, 0.2, 1);
    --t-fast: 150ms;
    --t-enter: 220ms;
    font-family: "Atkinson Hyperlegible Next Variable", system-ui, sans-serif;
    font-size: 15px;
    color: var(--graphite);
  }
  :global(html, body) {
    margin: 0;
    height: 100%;
    overflow: hidden;
    overscroll-behavior: none;
    background: var(--paper);
    -webkit-user-select: none;
    user-select: none;
    -webkit-touch-callout: none;
  }

  .ink {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
  }

  .ink.pen-hover {
    cursor: none;
  }
  .pen-ring {
    position: fixed;
    left: 0;
    top: 0;
    width: var(--d);
    height: var(--d);
    will-change: transform; /* its own layer: moving it never repaints the page */
    border-radius: 50%;
    pointer-events: none;
    /* Dark and light rings together read on any paper. */
    border: 1px solid rgb(0 0 0 / 0.55);
    box-shadow: 0 0 0 1px rgb(255 255 255 / 0.7);
  }

  /* Menus and panels open from where they are: a short fade and 4 px rise. */
  :global([role="menu"]),
  :global([role="dialog"]:not(.wheel)),
  :global(.settings-sheet) {
    animation: chrome-rise var(--t-enter) var(--ease);
  }
  @keyframes -global-chrome-rise {
    from {
      opacity: 0;
      translate: 0 4px;
    }
  }
  /* A press settles the control slightly. */
  :global(button:active:not(:disabled)) {
    scale: 0.96;
  }
  :global(button) {
    transition: scale 100ms var(--ease);
  }
  @media (prefers-reduced-motion: reduce) {
    :global([role="menu"]),
    :global([role="dialog"]),
    :global(.settings-sheet) {
      animation: none;
    }
    :global(button:active:not(:disabled)) {
      scale: none;
    }
  }

  .chrome {
    transition: opacity 200ms;
  }
  .chrome.dim-drawing.drawing {
    opacity: 0.25;
    transition-duration: 120ms;
  }
  .chrome > :global(*) {
    transition: opacity 200ms;
  }
  .chrome.dim-near.drawing > :global(.near) {
    opacity: 0.25;
    transition-duration: 120ms;
  }
  @media (prefers-reduced-motion: reduce) {
    .chrome {
      transition: none;
    }
  }

  /* Every control scales with the interface size; viewport sizes are given back in its units. */
  .ui {
    --vw: calc(100vw / var(--ui));
    --vh: calc(100dvh / var(--ui));
  }
  .rail {
    zoom: var(--rail);
    --vw: calc(100vw / (var(--ui) * var(--rail)));
    --vh: calc(100dvh / (var(--ui) * var(--rail)));
    position: fixed;
    left: max(12px, env(safe-area-inset-left));
    top: 50%;
    translate: 0 -50%;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 6px;
    border-radius: 18px; /* tools 12 + padding 6 */
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
    touch-action: none;
    /* Short windows: the rail scrolls rather than running off the screen. */
    max-height: calc(var(--vh) - 184px / var(--rail)); /* clear of the top groups and the page counter */
    overflow-y: auto;
    scrollbar-width: none;
  }
  @media (max-height: 860px) {
    .rail {
      gap: 6px;
    }
    .rail .tool {
      height: 38px;
    }
    .rail .sliders input {
      height: 72px;
    }
  }
  .rail > :global(*) {
    flex-shrink: 0;
  }
  .group,
  .history {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  /* Wide: tools in two columns, colours in three. */
  .rail.wide .group {
    display: grid;
    grid-template-columns: repeat(2, 48px);
    gap: 2px;
  }
  .rail.wide .swatches {
    grid-template-columns: repeat(3, 22px);
    gap: 8px;
  }
  .rail.wide .sliders {
    grid-template-columns: 24px 24px;
    gap: 6px 24px;
  }
  .rail.wide:is([data-edge="top"], [data-edge="bottom"]) .group {
    grid-template-columns: none;
    grid-template-rows: repeat(2, 44px);
    grid-auto-flow: column;
  }
  .rail.wide:is([data-edge="top"], [data-edge="bottom"]) .swatches {
    grid-template-rows: repeat(3, 22px);
  }
  .settings-sheet {
    position: fixed;
    top: calc(max(12px, env(safe-area-inset-top)) + 60px);
    right: max(12px, env(safe-area-inset-right));
    width: min(340px, calc(var(--vw) - 24px));
    max-height: calc(var(--vh) - 84px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 4px 8px 8px;
    border-radius: 16px;
    background: var(--paper);
    box-shadow: 0 8px 32px rgb(0 0 0 / 0.16), 0 0 0 1px var(--rule);
    z-index: 30;
  }
  .settings-sheet.left {
    right: auto;
    left: max(12px, env(safe-area-inset-left));
  }
  .settings-sheet {
    --sticky-top: 48px; /* the header's height, less the 4 px it rides up */
  }
  .settings-sheet header {
    position: sticky;
    top: -4px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 0 4px 6px;
    background: var(--paper);
    z-index: 1;
  }
  .settings-sheet h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }
  .history {
    position: fixed;
    top: max(12px, env(safe-area-inset-top));
    right: max(12px, env(safe-area-inset-right));
    flex-direction: row;
    align-items: center;
    gap: 4px;
    padding: 0 4px; /* as tall as the page button: 44 + hairlines */
    border-radius: 16px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
  }
  .sep {
    width: 1px;
    height: 24px;
    margin: 0 2px;
    background: var(--rule);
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

  .tool {
    width: 48px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
    background: transparent;
  }
  .history .tool {
    width: 44px;
  }
  .tool {
    position: relative;
    transition:
      background-color var(--t-fast) var(--ease),
      scale 100ms var(--ease);
  }
  .tool:hover:not(:disabled) {
    background: rgb(var(--shade-rgb) / 0.06);
  }
  .tool[aria-pressed="true"] {
    background: var(--surface);
  }
  /* The ledge: the active tool rests on a short strata line along the rail's outer side. */
  .rail .tool[aria-pressed="true"]::before {
    content: "";
    position: absolute;
    left: 2px;
    top: 10px;
    bottom: 10px;
    width: 3px;
    border-radius: 2px;
    background: var(--strata);
    animation: ledge-y var(--t-enter) var(--ease);
  }
  :global(html[data-rail="right"]) .rail .tool[aria-pressed="true"]::before {
    left: auto;
    right: 2px;
  }
  :global(html[data-rail="top"]) .rail .tool[aria-pressed="true"]::before,
  :global(html[data-rail="bottom"]) .rail .tool[aria-pressed="true"]::before {
    top: auto;
    bottom: 2px;
    left: 12px;
    right: 12px;
    width: auto;
    height: 3px;
    animation-name: ledge-x;
  }
  :global(html[data-rail="top"]) .rail .tool[aria-pressed="true"]::before {
    bottom: auto;
    top: 2px;
  }
  @keyframes ledge-y {
    from {
      scale: 1 0;
    }
  }
  @keyframes ledge-x {
    from {
      scale: 0 1;
    }
  }
  /* In the top group a pressed toggle is just a surface step. */
  .history .tool[aria-pressed="true"] {
    box-shadow: inset 0 0 0 1px var(--rule);
  }
  .layers {
    position: relative;
  }
  .layers rect {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
  }
  .layers[aria-expanded="true"] {
    background: var(--surface);
  }
  .layers.flash {
    color: var(--strata);
    animation: blocked 0.5s ease-in-out 3;
  }
  @keyframes blocked {
    50% {
      background: var(--surface);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .layers.flash {
      animation: none;
      background: var(--surface);
    }
  }
  .badge {
    position: absolute;
    right: 4px;
    top: 2px;
    min-width: 16px;
    height: 16px;
    padding: 0 3px;
    box-sizing: border-box;
    border-radius: 8px;
    background: var(--strata);
    color: var(--on-strata);
    font-size: 11px;
    line-height: 16px;
    font-variant-numeric: tabular-nums;
  }
  .tool:disabled {
    color: var(--slate);
    opacity: 0.45;
    cursor: default;
  }
  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .swatches {
    display: grid;
    grid-template-columns: repeat(2, 22px);
    gap: 4px;
    justify-content: center;
    padding-top: 10px;
    border-top: 1px solid var(--rule);
  }
  .swatch {
    width: 22px;
    height: 22px;
    padding: 0;
    border-radius: 50%;
    border: 2px solid var(--paper);
    background: var(--ink);
    box-shadow: 0 0 0 1px var(--rule);
    position: relative;
  }
  /* Visible dot stays small; the hit area grows to 44 px. */
  .swatch::after {
    content: "";
    position: absolute;
    inset: -11px;
  }
  .swatch[aria-pressed="true"] {
    box-shadow: 0 0 0 2px var(--strata);
  }

  .swatch.more {
    background: conic-gradient(#e04040, #e0c040, #40c060, #40a0e0, #8050d0, #e04040);
  }
  /* The ink in use leads the group, larger than the presets under it. */
  .swatch.current {
    grid-column: 1 / -1;
    justify-self: center;
    width: 34px;
    height: 34px;
    margin-bottom: 4px;
  }
  .swatch.current::before {
    inset: 4px;
  }
  .swatch.more::before {
    content: "";
    position: absolute;
    inset: 4px;
    border-radius: 50%;
    background: var(--ink);
    border: 1px solid var(--paper);
  }

  /* Size and opacity side by side, under a dot that previews both. */
  .sliders {
    display: grid;
    grid-template-columns: 24px 24px;
    justify-content: center;
    justify-items: center;
    gap: 6px 0;
    padding-top: 10px;
    border-top: 1px solid var(--rule);
  }
  .dot {
    grid-column: 1 / -1;
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
  }
  .dot::before {
    content: "";
    width: var(--d);
    height: var(--d);
    min-width: 2px;
    min-height: 2px;
    border-radius: 50%;
    background: var(--ink);
    opacity: var(--a);
  }
  /* Ink that would vanish against the toolbar sits on a backing of the opposite lightness. */
  .sliders .num {
    font-size: 10px;
    line-height: 1;
    color: var(--slate);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .sliders input {
    writing-mode: vertical-lr;
    direction: rtl;
    height: 96px;
    width: 24px;
    margin: 0;
    appearance: none;
    background: transparent;
    cursor: pointer;
  }
  /* A 6 px track that fills from the bottom, and a paper knob ringed in strata (as on the tool wheel). */
  .sliders input::-webkit-slider-runnable-track {
    width: 6px;
    border-radius: 3px;
    background: linear-gradient(to top, var(--strata) var(--p, 0%), var(--rule) var(--p, 0%));
  }
  .sliders input::-webkit-slider-thumb {
    appearance: none;
    width: 18px;
    height: 18px;
    margin-left: -6px;
    border-radius: 50%;
    background: var(--surface);
    box-shadow: inset 0 0 0 2px var(--strata), 0 1px 3px rgb(var(--shade-rgb) / 0.2);
  }
  .sliders input::-moz-range-track {
    width: 6px;
    border-radius: 3px;
    background: var(--rule);
  }
  .sliders input::-moz-range-progress {
    width: 6px;
    border-radius: 3px;
    background: var(--strata);
  }
  .sliders input::-moz-range-thumb {
    width: 18px;
    height: 18px;
    border: 0;
    border-radius: 50%;
    background: var(--surface);
    box-shadow: inset 0 0 0 2px var(--strata);
  }
  .ends {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-top: 6px;
    border-top: 1px solid var(--rule);
  }
  .chev,
  .grip {
    color: var(--slate);
  }
  .grip {
    cursor: grab;
    touch-action: none;
  }
  .grip path,
  .chev path {
    stroke-width: 2.4;
  }

  /* Docked right: mirror of the left. */
  .rail[data-edge="right"] {
    left: auto;
    right: max(12px, env(safe-area-inset-right));
  }
  /* Docked top or bottom: the rail lies down. */
  .rail[data-edge="top"],
  .rail[data-edge="bottom"] {
    top: calc((max(12px, env(safe-area-inset-top)) + 52px) / var(--rail));
    left: 50%;
    translate: -50% 0;
    flex-direction: row;
    align-items: center;
    max-width: calc(var(--vw) - 24px);
    max-height: none;
    overflow-x: auto;
  }
  .rail[data-edge="bottom"] {
    top: auto;
    bottom: max(12px, env(safe-area-inset-bottom));
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) :is(.group, .ends) {
    flex-direction: row;
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) :is(.swatches, .sliders, .ends) {
    padding: 0 0 0 10px;
    border-top: 0;
    border-left: 1px solid var(--rule);
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) .swatches {
    grid-template-columns: none;
    grid-template-rows: repeat(2, 22px);
    grid-auto-flow: column;
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) .sliders {
    grid-template-columns: 28px 100px;
    grid-template-rows: 22px 22px;
    gap: 0 6px;
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) .dot {
    grid-column: 1;
    grid-row: 1 / -1;
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) .sliders input {
    writing-mode: horizontal-tb;
    direction: ltr;
    width: 100px;
    height: 22px;
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) .sliders input::-webkit-slider-runnable-track {
    width: auto;
    height: 6px;
    background: linear-gradient(to right, var(--strata) var(--p, 0%), var(--rule) var(--p, 0%));
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) .sliders input::-webkit-slider-thumb {
    margin: -6px 0 0;
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) .num {
    display: none;
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) .swatch.current {
    grid-column: auto;
    grid-row: 1 / -1;
    align-self: center;
    margin: 0 4px 0 0;
  }
  .rail:is([data-edge="top"], [data-edge="bottom"]) .chev svg {
    rotate: 90deg;
  }
  .rail[data-edge="right"] .chev svg {
    rotate: 180deg;
  }
  .rail[hidden] {
    display: none;
  }
  /* Auto-hide: slid past its edge; a strip there brings it back. */
  .rail {
    transition: transform var(--t-enter) var(--ease);
  }
  .rail.away {
    transform: translateX(calc(-100% - 40px));
  }
  .rail.away[data-edge="right"] {
    transform: translateX(calc(100% + 40px));
  }
  .rail.away[data-edge="top"] {
    transform: translateY(calc(-100% - 120px));
  }
  .rail.away[data-edge="bottom"] {
    transform: translateY(calc(100% + 40px));
  }
  .rail-edge {
    position: fixed;
    z-index: 5;
    left: 0;
    top: 0;
    bottom: 0;
    width: 14px;
    touch-action: none;
  }
  .rail-edge::after {
    content: "";
    position: absolute;
    inset: 30% auto 30% 3px;
    width: 3px;
    border-radius: 2px;
    background: rgb(var(--shade-rgb) / 0.18);
  }
  .rail-edge[data-edge="right"] {
    left: auto;
    right: 0;
  }
  .rail-edge[data-edge="right"]::after {
    left: auto;
    right: 3px;
  }
  .rail-edge:is([data-edge="top"], [data-edge="bottom"]) {
    right: 0;
    bottom: auto;
    width: auto;
    height: 14px;
  }
  .rail-edge[data-edge="bottom"] {
    top: auto;
    bottom: 0;
  }
  .rail-edge:is([data-edge="top"], [data-edge="bottom"])::after {
    inset: 3px 35% auto 35%;
    width: auto;
    height: 3px;
  }
  .rail-edge[data-edge="bottom"]::after {
    inset: auto 35% 3px 35%;
  }
  @media (prefers-reduced-motion: reduce) {
    .rail {
      transition: none;
    }
  }
  .rail.collapsed {
    gap: 2px;
  }

  /* The resize tab: a short pill on the rail's outer edge, with a 44 px hit area. */
  .rail-size {
    position: fixed;
    width: 20px;
    height: 44px;
    translate: -50% -50%;
    left: calc((max(12px, env(safe-area-inset-left)) + 62px + var(--rail-extra)) * var(--rail));
    top: 50%;
    cursor: ew-resize;
    touch-action: none;
  }
  .rail-size::before {
    content: "";
    position: absolute;
    inset: 10px 7px;
    border-radius: 3px;
    background: var(--rule);
    box-shadow: 0 0 0 1px var(--paper);
  }
  .rail-size:hover::before,
  .rail-size:focus-visible::before {
    background: var(--strata);
  }
  .rail-size:focus-visible {
    outline: none;
  }
  .rail-size[data-edge="right"] {
    left: auto;
    right: calc((max(12px, env(safe-area-inset-right)) + 62px + var(--rail-extra)) * var(--rail));
    translate: 50% -50%;
  }
  .rail-size:is([data-edge="top"], [data-edge="bottom"]) {
    width: 44px;
    height: 20px;
    left: 50%;
    cursor: ns-resize;
  }
  .rail-size:is([data-edge="top"], [data-edge="bottom"])::before {
    inset: 7px 10px;
  }
  .rail-size[data-edge="top"] {
    top: calc(max(12px, env(safe-area-inset-top)) + 52px + (68px + var(--rail-extra)) * var(--rail));
  }
  .rail-size[data-edge="bottom"] {
    top: auto;
    bottom: calc((max(12px, env(safe-area-inset-bottom)) + 68px + var(--rail-extra)) * var(--rail));
    translate: -50% 50%;
  }

  /* Where panels that open beside the rail go, per edge (the rail's offsets grow with its size). */
  .ui {
    --beside-left: calc((max(12px, env(safe-area-inset-left)) + 62px + var(--rail-extra)) * var(--rail) + 8px);
    --beside-right: auto;
    --beside-top: 50%;
    --beside-bottom: auto;
    --beside-shift: 0 -50%;
    --beside-max: calc(var(--vh) - 140px);
  }
  :global(html[data-rail="right"]) .ui {
    --beside-left: auto;
    --beside-right: calc((max(12px, env(safe-area-inset-right)) + 62px + var(--rail-extra)) * var(--rail) + 8px);
  }
  :global(html[data-rail="top"]) .ui {
    --beside-left: 50%;
    --beside-top: calc(max(12px, env(safe-area-inset-top)) + 52px + (76px + var(--rail-extra)) * var(--rail));
    --beside-shift: -50% 0;
    --beside-max: calc(var(--vh) - 150px - 76px * var(--rail));
  }
  :global(html[data-rail="bottom"]) .ui {
    --beside-left: 50%;
    --beside-top: auto;
    --beside-bottom: calc((max(12px, env(safe-area-inset-bottom)) + 68px) * var(--rail) + 8px);
    --beside-shift: -50% 0;
    --beside-max: calc(var(--vh) - 150px - 76px * var(--rail));
  }

  .guest {
    position: fixed;
    top: max(12px, env(safe-area-inset-top));
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    gap: 12px;
    align-items: center;
    min-height: 44px;
    padding: 0 16px;
    border: 1px solid var(--rule);
    border-radius: 22px;
    background: var(--film);
    backdrop-filter: blur(12px);
    color: var(--graphite);
    font-size: 15px;
  }
  .plugin-notice {
    position: fixed;
    z-index: 30;
    left: 50%;
    bottom: 24px;
    translate: -50% 0;
    max-width: min(480px, calc(100vw - 48px));
    padding: 10px 16px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--paper);
    color: var(--graphite);
    box-shadow: var(--shadow);
    overflow-wrap: anywhere;
    pointer-events: none;
  }
  .guest .notice {
    color: var(--danger);
  }
  .guest button {
    min-height: 36px;
    padding: 0 12px;
    border: 1px solid var(--strata);
    border-radius: 10px;
    background: var(--paper);
    color: var(--strata);
  }
  .web-update {
    position: fixed;
    z-index: 6;
    left: 50%;
    bottom: max(16px, env(safe-area-inset-bottom));
    translate: -50% 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 6px 6px 16px;
    border-radius: 999px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
    color: var(--graphite);
    font-size: 14px;
  }
  .web-update button {
    min-height: 36px;
    padding: 0 14px;
    border: 0;
    border-radius: 999px;
    background: var(--strata);
    color: var(--paper);
    font: inherit;
    font-weight: 500;
    cursor: pointer;
  }
  .cursors {
    position: fixed;
    inset: 0;
    pointer-events: none;
  }
  .presence {
    position: fixed;
    top: calc(max(12px, env(safe-area-inset-top)) + 60px);
    right: max(12px, env(safe-area-inset-right));
  }
  .corner {
    position: fixed;
    right: max(12px, env(safe-area-inset-right));
    bottom: max(12px, env(safe-area-inset-bottom));
    display: flex;
    gap: 8px;
  }
  /* Zoom and pages read as one group: a single surface, split by a hairline. */
  /* A toolbar docked at the bottom owns that edge: zoom and pages sit above it. */
  :global(html[data-rail="bottom"]) .corner {
    bottom: calc(max(12px, env(safe-area-inset-bottom)) + (76px + var(--rail-extra)) * var(--rail));
  }
  .corner.joined {
    gap: 0;
    border-radius: 16px;
    border: 1px solid var(--rule);
    background: var(--film);
    backdrop-filter: blur(14px);
    box-shadow: var(--shadow);
  }
  .corner.joined .view {
    border: 0;
    border-radius: 0;
    background: transparent;
    backdrop-filter: none;
  }
  .corner.joined .view + .view {
    border-left: 1px solid var(--rule);
  }
  .view {
    min-height: 44px;
    padding: 0 14px;
    display: flex;
    gap: 10px;
    align-items: center;
    border: 1px solid var(--rule);
    border-radius: 16px;
    background: var(--film);
    backdrop-filter: blur(14px);
    box-shadow: var(--shadow);
    font-variant-numeric: tabular-nums;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  .hud {
    position: fixed;
    left: 50%;
    bottom: 12px;
    translate: -50% 0;
    max-width: min(62ch, calc(var(--vw) - 24px));
    padding: 8px 14px;
    border-radius: 12px;
    background: var(--graphite);
    color: var(--paper);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .error {
    position: fixed;
    inset: 0;
    margin: auto;
    height: fit-content;
    max-width: 40ch;
    text-align: center;
  }
</style>
