<script lang="ts">
  import type { FileStatus } from "$lib/doc/sync.svelte";

  // A small cloud that says how a file or folder stands with the sync server. Quiet when all is well.
  let { status }: { status: FileStatus } = $props();

  const LABEL: Record<FileStatus["state"], string> = {
    synced: "Synced",
    syncing: "Syncing",
    queued: "Waiting to sync",
    offline: "Offline: will sync when the server is reachable",
    error: "Sync problem",
  };
  const label = $derived(status.state === "error" ? `${LABEL.error}: ${status.message}` : LABEL[status.state]);
</script>

<svg class="badge {status.state}" viewBox="0 0 24 24" width="14" height="14" role="img" aria-label={label}>
  <title>{label}</title>
  <path d="M7 18h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 9.5 4.25 4.25 0 0 0 7 18Z" />
  {#if status.state === "syncing"}
    <path d="M12 15.5v-5m-2.2 2.2L12 10.5l2.2 2.2" />
  {:else if status.state === "queued" || status.state === "offline"}
    <path d="M4 4l16 16" />
  {:else if status.state === "error"}
    <path d="M12 10.5v3M12 15.8h.01" />
  {/if}
</svg>

<style>
  .badge {
    flex: none;
    fill: none;
    stroke: var(--slate);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
    vertical-align: -2px;
  }
  .syncing {
    stroke: var(--strata);
  }
  .error {
    stroke: var(--danger);
  }
</style>
