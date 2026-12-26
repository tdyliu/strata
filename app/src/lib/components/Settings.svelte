<script module lang="ts">
  import { canSync, native } from "$lib/doc/io";
  type Tab = "look" | "pen" | "perf" | "notes" | "sync" | "plugins";
  /** Settings reopen on the tab last used. */
  let lastTab: Tab = "look";
  const TABS: [Tab, string, boolean][] = [["look", "Look", false], ["pen", "Input", false], ["perf", "Performance", false], ["notes", "Notes", true], ["sync", canSync ? "Sync" : "Sharing", false], ["plugins", "Plugins", false]];
</script>

<script lang="ts">
  import { ANDROID, RAIL_MAX, RAIL_MIN, RAIL_SCALE, RAIL_WIDE, RAIL_WIDE_SCALE, UI_MAX, UI_MIN, endPreview, holdZoom, liveSizes, previewSize, type LibraryStore } from "$lib/doc/library.svelte";
  import { evenCap, evenCaps, measureRefresh } from "$lib/ink/fps";
  import { PEN_GRACE_MAX } from "$lib/ink/gestures";
  import { NOTES_MOVED, notesDirGet, notesDirSet } from "$lib/doc/io";
  import { appVersion, buildTime, reloadApp, webUpdate } from "$lib/web/update.svelte";
  import { open as openDialog } from "@tauri-apps/plugin-dialog";
  import CollabSettings from "./CollabSettings.svelte";
  import PluginSettings from "./PluginSettings.svelte";
  import PressureControl from "./PressureControl.svelte";
  import type { PressureSpec } from "$lib/ink/pressure";
  import SyncSettings from "./SyncSettings.svelte";
  import UpdateSettings from "./UpdateSettings.svelte";
  import { ACCENTS, shades } from "$lib/theme/tokens";
  import { systemAccent } from "$lib/theme/apply.svelte";
  import { gpuStatus } from "$lib/ink/gpu/pick";
  import { onMount } from "svelte";

  let gpu = $state(gpuStatus());
  onMount(() => {
    const on = () => (gpu = gpuStatus());
    window.addEventListener("strata-gpu", on);
    return () => window.removeEventListener("strata-gpu", on);
  });

  // App-wide settings, shown in the library menu and in the sheet over a note.
  let {
    store,
    onshortcuts,
    onwelcome,
    hold = true,
    pressure,
  }: {
    store: LibraryStore;
    onshortcuts?: () => void;
    /** Opens the welcome screen again. */
    onwelcome?: () => void;
    /** Keep this panel at its saved size while the interface size is previewed (off when the container does it). */
    hold?: boolean;
    /** Pressure response, when a note is open (the curve applies to its engine). */
    pressure?: { spec: PressureSpec; onchange: (spec: PressureSpec) => void; listen: (fn: ((p: number) => void) | null) => void };
  } = $props();

  let tab = $state<Tab>(lastTab);
  let displayHz = $state(0);
  measureRefresh().then((hz) => (displayHz = hz));
  const caps = $derived(evenCaps(displayHz || 60));

  const ui = $derived(liveSizes.ui ?? store.prefs.uiScale ?? 1);
  const rail = $derived(liveSizes.rail ?? store.prefs.rail.scale ?? RAIL_SCALE);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  /** Sliders preview live while dragged (nothing saved); release saves once. */
  function commit(which: "ui" | "rail", v: number) {
    if (which === "ui") store.setPref("uiScale", v);
    else store.setPref("rail", { ...store.prefs.rail, scale: v });
    endPreview(which);
  }
  let notesDir = $state("");
  let notesMsg = $state("");
  if (native && !ANDROID) notesDirGet().then((d) => (notesDir = d)).catch(() => {});
  /** Moves the notes folder to a picked folder; a folder that already holds files is refused. */
  async function changeNotesDir() {
    const picked = await openDialog({ directory: true, defaultPath: notesDir });
    if (typeof picked !== "string") return;
    try {
      const r = await notesDirSet(picked);
      if (r.kind === "targetNotEmpty") notesMsg = "That folder already has files in it. Pick an empty or new folder.";
      else {
        // Open tabs follow (the page listens), so a later save doesn't recreate the old folder.
        if (r.kind === "moved") window.dispatchEvent(new CustomEvent(NOTES_MOVED, { detail: [r.from, r.to] }));
        notesDir = picked;
        notesMsg = r.kind === "moved" ? "Notes moved." : "";
        void store.refresh();
      }
    } catch (e) {
      notesMsg = `Couldn't move the notes: ${e}`;
    }
  }
  // While the interface size is dragged this panel keeps its saved size, so the slider stays
  // under the finger instead of sliding away from it as everything else grows.
</script>

<div class="settings" style:zoom={hold ? holdZoom(store.prefs.uiScale ?? 1) : 1}>
    <div class="tabs" role="tablist" aria-label="Settings">
      {#each TABS.filter((t) => native || !t[2]) as [id, label] (id)}
        <button role="tab" aria-selected={tab === id} onclick={() => (tab = lastTab = id)}>{label}</button>
      {/each}
    </div>
    {#if tab === "look"}
    <h3 class="section">Appearance</h3>
    <fieldset class="seg">
      <legend>Theme</legend>
      {#each [["light", "Light"], ["dark", "Dark"], ["system", "Match system"]] as const as [v, label] (v)}
        <label><input type="radio" name="theme" checked={store.prefs.theme === v} onchange={() => store.setPref("theme", v)} />{label}</label>
      {/each}
    </fieldset>
    <fieldset class="seg">
      <legend>Dark shade</legend>
      {#each shades() as s (s.id)}
        <label><input type="radio" name="shade" checked={store.prefs.darkShade === s.id} onchange={() => store.setPref("darkShade", s.id)} />{s.label}</label>
      {/each}
      <p class="aside">Black saves power on AMOLED screens.</p>
    </fieldset>
    <fieldset>
      <legend>Accent colour</legend>
      <div class="accents" role="radiogroup" aria-label="Accent colour">
        <button
          class="accent system"
          role="radio"
          aria-checked={store.prefs.accent === "system"}
          aria-label={ANDROID ? "Wallpaper colour" : "System accent colour"}
          title={ANDROID ? "Wallpaper colour" : "System accent colour"}
          style:--swatch={systemAccent.light ?? "transparent"}
          onclick={() => store.setPref("accent", "system")}
        ></button>
        {#each ACCENTS as [id, label, hex] (id)}
          <button class="accent" role="radio" aria-checked={(store.prefs.accent ?? "teal") === id} aria-label={label} title={label} style:--swatch={hex} onclick={() => store.setPref("accent", id)}></button>
        {/each}
      </div>
      {#if store.prefs.accent === "system" && !systemAccent.light}<p class="aside">This device doesn't share a system colour, so Teal is used.</p>{/if}
    </fieldset>
    <fieldset>
      <legend>Pages in dark theme</legend>
      <label><input type="checkbox" checked={store.prefs.darkPages} onchange={(e) => store.setPref("darkPages", e.currentTarget.checked)} />Adjust page colour for dark theme</label>
      <p class="aside">Pages with no paper colour turn dark and their ink turns light. Coloured paper, pictures and exports stay as they are.</p>
    </fieldset>
    <h3 class="section">Display</h3>
    <fieldset>
      <legend>Interface size</legend>
      <label class="range">
        <input
          type="range"
          aria-label="Interface size"
          min={UI_MIN}
          max={UI_MAX}
          step="0.05"
          value={ui}
          oninput={(e) => previewSize("ui", +e.currentTarget.value)}
          onchange={(e) => commit("ui", +e.currentTarget.value)}
        />
        <output>{pct(ui)}</output>
      </label>
    </fieldset>
    <fieldset class="seg">
      <legend>While drawing, controls</legend>
      {#each [["drawing", "Fade"], ["near", "Fade only near the pen"], ["never", "Stay as they are"]] as const as [v, label] (v)}
        <label><input type="radio" name="dim" checked={store.prefs.dim === v} onchange={() => store.setPref("dim", v)} />{label}</label>
      {/each}
    </fieldset>
    <fieldset>
      <legend>Toolbar</legend>
      <label><input type="checkbox" checked={!store.prefs.railHidden} onchange={(e) => store.setPref("railHidden", !e.currentTarget.checked)} />Show the toolbar</label>
      {#if !store.prefs.railHidden}<label><input type="checkbox" checked={store.prefs.railAuto} onchange={(e) => store.setPref("railAuto", e.currentTarget.checked)} />Hide the toolbar at the screen edge until a pen or pointer comes near</label>
        <p class="aside">Hover the pen or mouse at that edge, or tap the line there, to bring it back. It leaves again when you move away or start writing.</p>{/if}
      {#if store.prefs.railHidden}<p class="aside">Change tools from the tool wheel: pen side button, right-click, the Tab key, or keep a small wheel in the corner (under Input).</p>{/if}
    </fieldset>
    <fieldset>
      <legend>Toolbar width</legend>
      <label><input type="radio" name="rail-width" checked={rail < RAIL_WIDE} onchange={() => commit("rail", RAIL_SCALE)} />Standard: 6 brushes, 6 colours</label>
      <label><input type="radio" name="rail-width" checked={rail >= RAIL_WIDE} onchange={() => commit("rail", RAIL_WIDE_SCALE)} />Wide: up to 12 brushes, 12 colours from the wheel's palette</label>
      <p class="aside">Or drag the tab on the toolbar's edge.</p>
    </fieldset>
    {/if}
    {#if tab === "perf"}
    <fieldset>
      <legend>Strokes</legend>
      <label><input type="checkbox" checked={store.prefs.smoothInk} onchange={(e) => store.setPref("smoothInk", e.currentTarget.checked)} />Smooth fast curves</label>
      <p class="aside">Draws a curve between pen samples, so quick arcs stay round. Turn off if drawing lags on a slower device.</p>
    </fieldset>
    <fieldset class="seg">
      <legend>Brush images</legend>
      <label><input type="radio" name="quality" checked={store.prefs.imageQuality === "standard"} onchange={() => store.setPref("imageQuality", "standard")} />Standard (faster, less memory)</label>
      <label><input type="radio" name="quality" checked={store.prefs.imageQuality === "high"} onchange={() => store.setPref("imageQuality", "high")} />High detail</label>
    </fieldset>
    <fieldset>
      <legend>Frame rate when panning and zooming</legend>
      <label><input type="radio" name="fps" checked={!store.prefs.fps} onchange={() => store.setPref("fps", 0)} />Highest your display allows{displayHz ? ` (${displayHz} Hz)` : ""}</label>
      {#each caps as r (r)}
        <label><input type="radio" name="fps" checked={!!store.prefs.fps && displayHz > 0 && Math.round(evenCap(store.prefs.fps, displayHz)) === r} onchange={() => store.setPref("fps", r)} />{r} fps (saves battery)</label>
      {/each}
      <label><input type="checkbox" checked={store.prefs.overview} onchange={(e) => store.setPref("overview", e.currentTarget.checked)} />Rough preview while moving (uses up to 8 MB of graphics memory)</label>
    </fieldset>
    <fieldset class="seg">
      <legend>Renderer</legend>
      {#each [["auto", "Automatic"], ["webgpu", "WebGPU"], ["webgl2", "WebGL2"]] as const as [v, label] (v)}
        <label><input type="radio" name="renderer" checked={store.prefs.renderer === v} onchange={() => store.setPref("renderer", v)} />{label}</label>
      {/each}
      <p class="aside" data-testid="gpu-status">
        Drawing with {gpu.using === "webgpu" ? "WebGPU" : "WebGL2"}{gpu.adapter ? ` on ${gpu.adapter}` : ""}.{gpu.reason && gpu.using === "webgl2" && store.prefs.renderer !== "webgl2" ? ` WebGPU isn't used: ${gpu.reason}.` : ""}
        Automatic uses WebGPU only where it draws the same as WebGL2 and shows pen ink as soon.
      </p>
    </fieldset>
    {/if}
    {#if tab === "pen"}
    {#if pressure}
      <fieldset>
        <legend>Pen pressure</legend>
        <PressureControl inline spec={pressure.spec} onchange={pressure.onchange} listen={pressure.listen} />
      </fieldset>
    {/if}
    <fieldset>
      <legend>Pen side button</legend>
      {#each [["erase-cut", "Erase, cutting where it passes"], ["erase-whole", "Erase whole strokes"], ["lasso", "Lasso"], ["none", "Nothing"]] as const as [v, label] (v)}
        <label><input type="radio" name="pen-button" checked={store.prefs.penButton === v} onchange={() => store.setPref("penButton", v)} />{label}</label>
      {/each}
    </fieldset>
    <fieldset>
      <legend>Pen pointer</legend>
      <button class="quiet" onclick={() => store.setPref("toured", false)} disabled={!store.prefs.toured}>Show the tour on the next note</button>
      <label><input type="checkbox" checked={store.prefs.penRing} onchange={(e) => store.setPref("penRing", e.currentTarget.checked)} />Show the brush size under a hovering pen</label>
    </fieldset>
    <fieldset>
      <legend>Fingers on the canvas</legend>
      <label><input type="radio" name="finger" checked={store.prefs.finger === "auto"} onchange={() => store.setPref("finger", "auto")} />Draw until a pen is used on this device, then navigate</label>
      <label><input type="radio" name="finger" checked={store.prefs.finger === "draw"} onchange={() => store.setPref("finger", "draw")} />Always draw</label>
      <label><input type="radio" name="finger" checked={store.prefs.finger === "navigate"} onchange={() => store.setPref("finger", "navigate")} />Only navigate</label>
    </fieldset>
    <fieldset>
      <legend>Floating eraser button</legend>
      <label><input type="radio" name="eraserButton" checked={store.prefs.eraserButton === "auto"} onchange={() => store.setPref("eraserButton", "auto")} />Automatic (web app on a touch screen)</label>
      <label><input type="radio" name="eraserButton" checked={store.prefs.eraserButton === "show"} onchange={() => store.setPref("eraserButton", "show")} />Always show</label>
      <label><input type="radio" name="eraserButton" checked={store.prefs.eraserButton === "hide"} onchange={() => store.setPref("eraserButton", "hide")} />Hide</label>
      <p class="aside">For pens whose own erase button or gesture doesn't reach Strata, like an Apple Pencil in Safari. Tap to switch, hold to erase while you write, drag to move it.</p>
    </fieldset>
    <fieldset>
      <legend>Ignore fingers after the pen</legend>
      <label class="range">
        <input
          type="range"
          aria-label="Ignore fingers after the pen"
          min="0"
          max={PEN_GRACE_MAX}
          step="50"
          value={store.prefs.penGrace}
          onchange={(e) => store.setPref("penGrace", +e.currentTarget.value)}
        />
        <output>{(store.prefs.penGrace / 1000).toFixed(2)} s</output>
      </label>
      <p class="aside">Stops your hand from moving the page while you write. Shorter lets you pan sooner; longer catches more palms.</p>
    </fieldset>
    <fieldset>
      <legend>Shapes (draw, then hold still)</legend>
      {#each [[350, "Snap quickly"], [500, "Snap after half a second"], [800, "Snap after a long hold"], [0, "Never snap"]] as [ms, label] (ms)}
        <label><input type="radio" name="shape-hold" checked={store.prefs.shapeHold === ms} onchange={() => store.setPref("shapeHold", +ms)} />{label}</label>
      {/each}
      <label><input type="checkbox" checked={store.prefs.shapesEditable} onchange={(e) => store.setPref("shapesEditable", e.currentTarget.checked)} />Shapes stay editable (select one to get its handles back)</label>
    </fieldset>
    <fieldset>
      <legend>Finger held still on the page</legend>
      {#each [["lasso", "Starts a lasso (drag to select)"], ["wheel", "Opens the tool wheel"], ["none", "Nothing"]] as const as [v, label] (v)}
        <label><input type="radio" name="finger-hold" checked={store.prefs.fingerHold === v} onchange={() => store.setPref("fingerHold", v)} />{label}</label>
      {/each}
    </fieldset>
    <fieldset>
      <legend>Tool wheel opens with</legend>
      <label><input type="checkbox" checked={store.prefs.wheelRightClick} onchange={(e) => store.setPref("wheelRightClick", e.currentTarget.checked)} />Right-click</label>
      {#if ANDROID || store.prefs.hoverButtonSeen}
        <label><input type="checkbox" checked={store.prefs.wheelPenHover} onchange={(e) => store.setPref("wheelPenHover", e.currentTarget.checked)} />Pen side button, pressed while hovering</label>
      {/if}
      <label><input type="checkbox" checked={store.prefs.wheelPinned} onchange={(e) => store.setPref("wheelPinned", e.currentTarget.checked)} />Keep a small wheel in the corner</label>
      <p class="aside">The Tab key opens it too (change it under Keyboard shortcuts).</p>
    </fieldset>
    {/if}
    {#if tab === "notes" && native}
      <h3 class="section">Storage</h3>
      {#if !ANDROID}
      <fieldset>
        <legend>Notes folder</legend>
        <p class="aside path">{notesDir}</p>
        <button class="shortcuts" onclick={changeNotesDir}>Change…</button>
        {#if notesMsg}<p class="aside">{notesMsg}</p>{/if}
      </fieldset>
      {/if}
      <fieldset>
        <legend>When Strata opens</legend>
        {#each [["resume", "Reopen the notes I had open"], ["home", "Show the library"], ["new", "Start a new note"]] as const as [v, label] (v)}
          <label><input type="radio" name="start" checked={store.prefs.start === v} onchange={() => store.setPref("start", v)} />{label}</label>
        {/each}
      </fieldset>
      <fieldset>
        <legend>New notes are</legend>
        <label><input type="radio" name="new-kind" checked={store.prefs.newKind === "pages"} onchange={() => store.setPref("newKind", "pages")} />Pages</label>
        <label><input type="radio" name="new-kind" checked={store.prefs.newKind === "canvas"} onchange={() => store.setPref("newKind", "canvas")} />Canvas (no page edges)</label>
        <p class="aside">The arrow next to New note, or holding it, offers the other kind.</p>
      </fieldset>
      <fieldset>
        <legend>When a new note's name is taken</legend>
        <label><input type="radio" name="same-name" checked={store.prefs.sameName === "rename"} onchange={() => store.setPref("sameName", "rename")} />Pick a new name (Trip 2)</label>
        <label><input type="radio" name="same-name" checked={store.prefs.sameName === "replace"} onchange={() => store.setPref("sameName", "replace")} />Replace the existing note (it moves to the Bin)</label>
      </fieldset>
      <fieldset>
        <legend>Opening notes</legend>
        <label><input type="checkbox" checked={store.prefs.reopenPlace} onchange={(e) => store.setPref("reopenPlace", e.currentTarget.checked)} />Open notes where you left off</label>
      </fieldset>
    {/if}
    {#if tab === "sync"}
      <h3 class="section">Collaboration</h3>
      <CollabSettings />
    {/if}
    {#if tab === "sync" && canSync}
      <h3 class="section">Sync</h3>
      <SyncSettings />
    {/if}
    {#if tab === "sync" && native}
      <h3 class="section">Updates</h3>
      <UpdateSettings {store} />
    {/if}
    {#if tab === "plugins"}
      <PluginSettings />
    {/if}
    {#if onshortcuts}
      <button class="shortcuts" onclick={onshortcuts}>Keyboard shortcuts</button>
    {/if}
    {#if native && onwelcome}
      <button class="shortcuts" onclick={onwelcome}>Show welcome again</button>
    {/if}
    {#if !native}
      <button class="shortcuts" onclick={reloadApp}>{webUpdate.ready ? "Update and reload" : "Reload"}</button>
    {/if}
    <p class="version">
      Strata {appVersion}{native ? "" : " web app"}{#if !native && buildTime}, built {buildTime.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}{/if}
    </p>
</div>

<style>
  .settings {
    display: grid;
    gap: 6px;
  }
  .tabs {
    position: sticky;
    top: var(--sticky-top, 0); /* under the sheet's own sticky title */
    z-index: 1;
    display: flex;
    gap: 2px;
    padding: 4px 0 8px;
    overflow-x: auto;
    scrollbar-width: none;
    background: var(--paper);
  }
  .tabs button {
    position: relative;
    flex: none;
    min-height: 40px;
    padding: 0 8px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--slate);
    font: inherit;
    transition: background-color var(--t-fast) var(--ease);
  }
  .tabs button:hover {
    background: rgb(var(--shade-rgb) / 0.06);
  }
  .tabs button[aria-selected="true"] {
    color: var(--graphite);
    background: var(--surface);
  }
  .tabs button[aria-selected="true"]::after {
    content: "";
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 4px;
    height: 2px;
    border-radius: 1px;
    background: var(--strata);
  }
  /* The tab names the group: the first heading under it needs no rule. */
  .tabs + .section {
    margin-top: 0;
    padding-top: 4px;
    border-top: 0;
  }
  .section {
    margin: 8px 6px 0;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
    font-size: 13px;
    font-weight: 500;
  }
  .path {
    overflow-wrap: anywhere;
  }
  .aside {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--slate);
  }
  .version {
    margin: 8px 6px 4px;
    color: var(--slate);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    user-select: text;
    -webkit-user-select: text;
  }
  .shortcuts {
    min-height: 44px;
    margin: 4px 6px;
    border: 0;
    border-radius: 8px;
    background: var(--rule);
    font: inherit;
    color: inherit;
    cursor: pointer;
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
  /* Short choices as one segmented control: the radios stay (keyboard, screen readers), drawn as segments. */
  fieldset.seg {
    display: flex;
    flex-wrap: wrap;
  }
  fieldset.seg > .aside {
    flex-basis: 100%;
  }
  fieldset.seg > label {
    flex: 1 1 0;
    min-width: 0;
  }
  fieldset.seg > .aside {
    margin-top: 4px;
  }
  fieldset.seg > label {
    justify-content: center;
    min-height: 40px;
    padding: 0 8px;
    border: 1px solid var(--rule);
    margin-left: -1px;
    text-align: center;
    line-height: 1.2;
    cursor: pointer;
    transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
  }
  fieldset.seg > label:first-of-type {
    margin-left: 0;
    border-radius: 10px 0 0 10px;
  }
  fieldset.seg > label:last-of-type {
    border-radius: 0 10px 10px 0;
  }
  fieldset.seg > label:has(input:checked) {
    position: relative;
    background: rgb(var(--strata-rgb) / 0.12);
    border-color: var(--strata);
    color: var(--graphite);
    font-weight: 500;
    z-index: 1;
  }
  fieldset.seg > label:has(input:focus-visible) {
    outline: 2px solid var(--strata);
    outline-offset: 1px;
    z-index: 2;
  }
  fieldset.seg input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .accents {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 4px 0;
  }
  .accent {
    width: 36px;
    height: 36px;
    padding: 0;
    border-radius: 50%;
    border: 0;
    background: var(--swatch);
    box-shadow: inset 0 0 0 1px rgb(var(--shade-rgb) / 0.16);
    cursor: pointer;
  }
  .accent[aria-checked="true"] {
    box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--graphite);
  }
  /* The system swatch: the colour it found, inside a ring split like a colour wheel. */
  .accent.system {
    background:
      radial-gradient(circle, var(--swatch) 0 9px, transparent 10px),
      conic-gradient(#c8412e, #c99a2e, #4f7a2e, #1f6e78, #2450a8, #7a3b6e, #c8412e);
  }
  .range input {
    flex: 1;
    width: auto;
    height: 28px;
  }
  .range output {
    min-width: 4ch;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
</style>
