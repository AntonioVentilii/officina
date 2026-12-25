<script lang="ts">
  import type { TaskDetail } from '#lib/types.ts';
  import RunRow from './RunRow.svelte';

  interface Props {
    task: TaskDetail;
    /** Which runs show their log, by run id. */
    openRuns: Record<string, boolean>;
  }

  let { task, openRuns = $bindable() }: Props = $props();
</script>

{#if task.runs.length}
  <div class="runs">
    {#each [...task.runs].reverse() as run (run.id)}
      <RunRow
        {run}
        bind:open={() => openRuns[run.id] ?? false, (value) => (openRuns[run.id] = value)}
      />
    {/each}
  </div>
{:else}
  <p class="empty">No agent has worked on this task yet.</p>
{/if}

<style>
  .runs {
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--rule);
  }

  .empty {
    margin: 0;
    padding: 24px 0;
    color: var(--text-3);
  }
</style>
