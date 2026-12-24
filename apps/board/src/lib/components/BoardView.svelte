<script lang="ts">
  import { tick } from 'svelte';
  import { page } from '$app/state';
  import { boardColumns, type BoardFilter } from '#lib/board-filter.ts';
  import { settle, unsettle } from '#lib/motion.ts';
  import { board } from '#lib/state/board.svelte.ts';
  import BoardColumn from './BoardColumn.svelte';
  import BoardToolbar from './BoardToolbar.svelte';
  import NewRequest from './NewRequest.svelte';

  let filter = $state<BoardFilter>({ query: '', onlyMine: false, lanes: [], showClosed: false });
  let creating = $state(false);

  const activeNumber = $derived(Number(page.params.number ?? 0));
  const columns = $derived(boardColumns(board.tasks, filter));

  $effect(() => {
    if (board.loaded) void tick().then(settle);
    else unsettle();
  });
</script>

<section class="board">
  <BoardToolbar bind:filter onrequest={() => (creating = true)} />
  <div class="columns">
    {#each columns as column, index (column.id)}
      <BoardColumn {column} {index} {activeNumber} />
    {/each}
  </div>
</section>

{#if creating}
  <NewRequest onclose={() => (creating = false)} />
{/if}

<style>
  .board {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }

  .columns {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(230px, 1fr);
    overflow-x: auto;
  }

  @media (max-width: 720px) {
    .columns {
      grid-auto-columns: calc(100vw - 32px);
      scroll-snap-type: x mandatory;
    }
  }
</style>
