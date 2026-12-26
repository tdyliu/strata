<script lang="ts">
  // A plugin command's options, beside the page. The plugin only describes them (plugin.json): Strata
  // draws the panel, so a plugin can't put anything of its own on screen.
  import { onDestroy, untrack } from "svelte";
  import type { InkEngine } from "$lib/ink/engine";
  import type { Options } from "$lib/plugins/manifest";
  import { runCommand } from "$lib/plugins/run";
  import type { ActiveCommand } from "$lib/plugins/store.svelte";
  import { fit } from "./fit";
  import OptionFields from "./OptionFields.svelte";

  let {
    engine,
    command: c,
    files,
    onrun,
    onsay,
    onclose,
  }: {
    engine: InkEngine;
    command: ActiveCommand;
    /** The open note's files. */
    files: () => Map<string, Uint8Array> | undefined;
    onrun: (o: Options) => Promise<void>;
    onsay: (text: string, ms?: number) => void;
    onclose: () => void;
  } = $props();

  const options: Options = $state(untrack(() => ({ ...c.command.defaults })));
  let drawing = $state(untrack(() => c.command.tool));
  let running = $state(false);

  // As a tool: each stroke drawn goes through the command, in turn.
  let queue: Promise<void> = Promise.resolve();
  const ink = (page: number, id: string) => {
    const [doc, o] = [engine.doc, $state.snapshot(options)];
    queue = queue.then(async () => {
      const f = files();
      if (!drawing || !f || engine.doc !== doc) return;
      try {
        const said = await runCommand(engine, c, f, o, { page, id });
        if (said) onsay(said);
      } catch (e) {
        drawing = false;
        onsay(`${c.command.label} stopped. ${e instanceof Error ? e.message : e}`, 12_000);
      }
    });
  };
  $effect(() => {
    if (!drawing) return;
    const e = engine;
    e.onInk = ink;
    return () => void (e.onInk === ink && (e.onInk = undefined));
  });
  onDestroy(() => (drawing = false));

  async function run() {
    running = true;
    await onrun($state.snapshot(options));
    running = false;
  }
</script>

<section class="panel" aria-label={c.command.label} use:fit>
  <header>
    <h2>{c.command.label}<small>{c.plugin.manifest.name}</small></h2>
    <button class="close" aria-label="Close {c.command.label}" title="Close" onclick={onclose}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
    </button>
  </header>
  {#if c.command.tool}
    <label class="use"><span>Use on each stroke I draw</span><input type="checkbox" role="switch" bind:checked={drawing} /></label>
  {/if}
  <OptionFields fields={c.command.fields} values={options} />
  <button class="run" disabled={running} onclick={run}>{c.command.tool ? "Run on this page" : "Run"}</button>
</section>

<style>
  .panel {
    position: fixed;
    left: var(--beside-left);
    right: var(--beside-right);
    top: var(--beside-top);
    bottom: var(--beside-bottom);
    translate: var(--beside-shift);
    box-sizing: border-box;
    width: min(300px, calc(100vw - 24px));
    padding: 8px 12px 12px;
    border: 1px solid var(--rule);
    border-radius: 14px;
    background: var(--paper);
    color: var(--graphite);
    box-shadow: var(--shadow);
  }
  header {
    display: flex;
    align-items: start;
    justify-content: space-between;
    gap: 8px;
  }
  h2 {
    display: grid;
    margin: 8px 0 4px;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.25;
    overflow-wrap: anywhere;
  }
  small {
    font-size: 12px;
    font-weight: 400;
    color: var(--slate);
  }
  .close {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -2px -8px 0 0;
    border: 0;
    border-radius: 10px;
    background: none;
    color: var(--slate);
  }
  .close svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
  }
  .use {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 44px;
  }
  .use input {
    accent-color: var(--strata);
  }
  .run {
    width: 100%;
    min-height: 44px;
    margin-top: 8px;
    border: 1px solid var(--strata);
    border-radius: 10px;
    background: var(--paper);
    color: var(--strata);
    font: inherit;
  }
  .run:disabled {
    opacity: 0.5;
  }
</style>
