<script lang="ts">
  // Options described as data (an exporter's, or a plugin command's), as form rows.
  import type { OptionField } from "$lib/export/registry";

  /** `values` is the caller's state, changed in place. */
  let { fields, values }: { fields: OptionField[]; values: Record<string, unknown> } = $props();
</script>

{#each fields as f (f.key)}
  <label class="row">
    <span>{f.label}</span>
    {#if f.kind === "select"}
      <select value={values[f.key]} onchange={(e) => (values[f.key] = f.choices[e.currentTarget.selectedIndex][0])}>
        {#each f.choices as [v, l] (v)}<option value={v}>{l}</option>{/each}
      </select>
    {:else if f.kind === "range"}
      <span class="range">
        <input type="range" min={f.min} max={f.max} step={f.step} value={values[f.key] as number} oninput={(e) => (values[f.key] = e.currentTarget.valueAsNumber)} />
        <output>{values[f.key]}</output>
      </span>
    {:else}
      <input type="checkbox" role="switch" checked={values[f.key] as boolean} onchange={(e) => (values[f.key] = e.currentTarget.checked)} />
    {/if}
  </label>
{/each}

<style>
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 44px;
  }
  .row > span:first-child {
    overflow-wrap: anywhere;
  }
  select {
    min-height: 36px;
    max-width: 60%;
    font: inherit;
  }
  input[type="checkbox"] {
    accent-color: var(--strata);
  }
  .range {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .range input {
    width: 120px;
    min-height: 32px;
    accent-color: var(--strata);
  }
  output {
    min-width: 3ch;
    text-align: right;
    font-variant-numeric: tabular-nums;
    color: var(--slate);
  }
</style>
