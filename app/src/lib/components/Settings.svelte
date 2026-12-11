<script lang="ts">
  import { ANDROID, RAIL_MAX, RAIL_MIN, RAIL_SCALE, UI_MAX, UI_MIN, endPreview, holdZoom, liveSizes, previewSize, type LibraryStore } from "$lib/doc/library.svelte";
  import { measureRefresh } from "$lib/ink/fps";
  import { NOTES_MOVED, native, notesDirGet, notesDirSet } from "$lib/doc/io";
  import { open as openDialog } from "@tauri-apps/plugin-dialog";
  import CollabSettings from "./CollabSettings.svelte";
  import SyncSettings from "./SyncSettings.svelte";
  import UpdateSettings from "./UpdateSettings.svelte";
  import { shades } from "$lib/theme/tokens";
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
  }: {
    store: LibraryStore;
    onshortcuts?: () => void;
    /** Opens the welcome screen again. */
    onwelcome?: () => void;
    /** Keep this panel at its saved size while the interface size is previewed (off when the container does it). */
    hold?: boolean;
  } = $props();

  let displayHz = $state(0);
  measureRefresh().then((hz) => (displayHz = hz));
  const caps = $derived([120, 90, 60, 30].filter((r) => !displayHz || r < displayHz));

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
    <h3 class="section">Appearance</h3>
    <fieldset>
      <legend>Theme</legend>
      {#each [["light", "Light"], ["dark", "Dark"], ["system", "Match system"]] as const as [v, label] (v)}
        <label><input type="radio" name="theme" checked={store.prefs.theme === v} onchange={() => store.setPref("theme", v)} />{label}</label>
      {/each}
    </fieldset>
    <fieldset>
      <legend>Dark shade</legend>
      {#each shades() as s (s.id)}
        <label><input type="radio" name="shade" checked={store.prefs.darkShade === s.id} onchange={() => store.setPref("darkShade", s.id)} />{s.label}</label>
      {/each}
      <p class="aside">Black saves power on OLED screens.</p>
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
    <fieldset>
      <legend>Toolbar size</legend>
      <label class="range">
        <input
          type="range"
          aria-label="Toolbar size"
          min={RAIL_MIN}
          max={RAIL_MAX}
          step="0.05"
          value={rail}
          oninput={(e) => previewSize("rail", +e.currentTarget.value)}
          onchange={(e) => commit("rail", +e.currentTarget.value)}
        />
        <output>{pct(rail)}</output>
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
      <label><input type="checkbox" checked={store.prefs.overview} onchange={(e) => store.setPref("overview", e.currentTarget.checked)} />Rough preview while moving (uses up to 8 MB of graphics memory)</label>
    </fieldset>
    <fieldset>
      <legend>Renderer</legend>
      {#each [["auto", "Automatic"], ["webgpu", "WebGPU"], ["webgl2", "WebGL2"]] as const as [v, label] (v)}
        <label><input type="radio" name="renderer" checked={store.prefs.renderer === v} onchange={() => store.setPref("renderer", v)} />{label}</label>
      {/each}
      <p class="aside" data-testid="gpu-status">
        Drawing with {gpu.using === "webgpu" ? "WebGPU" : "WebGL2"}{gpu.adapter ? ` on ${gpu.adapter}` : ""}.{gpu.reason && gpu.using === "webgl2" && store.prefs.renderer !== "webgl2" ? ` WebGPU isn't used: ${gpu.reason}.` : ""}
        Automatic uses WebGPU only where it draws the same as WebGL2 and shows pen ink as soon.
      </p>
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
    {#if native}
      <h3 class="section">Storage</h3>
      {#if !ANDROID}
      <fieldset>
        <legend>Notes folder</legend>
        <p class="aside path">{notesDir}</p>
        <button class="shortcuts" onclick={changeNotesDir}>Change…</button>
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
    {#if native}
      <h3 class="section">Collaboration</h3>
      <CollabSettings />
      <h3 class="section">Sync</h3>
      <SyncSettings />
      <h3 class="section">Updates</h3>
      <UpdateSettings {store} />
    {/if}
    {#if onshortcuts}
      <button class="shortcuts" onclick={onshortcuts}>Keyboard shortcuts</button>
    {/if}
    {#if native && onwelcome}
      <button class="shortcuts" onclick={onwelcome}>Show welcome again</button>
    {/if}
</div>

<style>
  .settings {
    display: grid;
    gap: 6px;
  }
  .section {
    margin: 8px 6px 0;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
    font-size: 13px;
    font-weight: 600;
  }
  .path {
    overflow-wrap: anywhere;
  }
  .aside {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--slate);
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
