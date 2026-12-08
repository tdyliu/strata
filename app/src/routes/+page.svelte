<script lang="ts">
  import { invoke, isTauri } from "@tauri-apps/api/core";

  let info = $state("browser preview");
  if (isTauri()) {
    invoke<[string, number]>("format_info").then(([ext, v]) => (info = `.${ext} · format v${v}`));
  }
</script>

<main>
  <h1>Strata</h1>
  <p data-testid="format-info">{info}</p>
</main>

<style>
  :global(html, body) {
    margin: 0;
    height: 100%;
    overscroll-behavior: none;
    font-family: system-ui, sans-serif;
  }
  main {
    height: 100vh;
    display: grid;
    place-content: center;
    text-align: center;
  }
  h1 {
    margin: 0;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  p {
    opacity: 0.6;
  }
</style>
