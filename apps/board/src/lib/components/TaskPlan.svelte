<script lang="ts">
  import { ago } from '#lib/format.ts';
  import { clock } from '#lib/state/clock.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import Markdown from './Markdown.svelte';

  interface Props {
    specs: TaskDetail['specs'];
    /** The version picked to read; null reads the latest. */
    version: number | null;
  }

  let { specs, version = $bindable() }: Props = $props();

  const spec = $derived(specs.find((item) => item.version === version) ?? specs.at(-1) ?? null);
</script>

{#if spec}
  <div class="spec-head">
    {#if specs.length > 1}
      <div class="versions">
        {#each specs as item (item.version)}
          <button
            class="tab"
            class:on={item.version === spec.version}
            aria-pressed={item.version === spec.version}
            onclick={() => (version = item.version)}
          >
            v{item.version}
          </button>
        {/each}
      </div>
    {/if}
    <span class="faint">Version {spec.version} by {spec.author}, {ago(spec.at, clock.now)}</span>
  </div>
  <article class="spec"><Markdown source={spec.body} /></article>
{:else}
  <p class="empty">No plan yet. An agent writes one once the request is accepted.</p>
{/if}

<style>
  .spec-head {
    display: flex;
    align-items: baseline;
    gap: 18px;
    margin-bottom: 14px;
    font-size: 13px;
  }

  .versions {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 2px 12px;
  }

  .versions button {
    padding: 2px 0 4px;
    font-size: 13px;
  }

  .spec {
    padding-top: 6px;
  }

  .empty {
    margin: 0;
    padding: 24px 0;
    color: var(--text-3);
  }

  :global([data-look='tecnica']) .spec {
    padding: 20px 24px;
    border: 1.5px solid var(--rule);
    background: var(--panel);
  }
</style>
