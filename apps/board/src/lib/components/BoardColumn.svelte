<script lang="ts">
  import { flip } from 'svelte/animate';
  import type { FilledColumn } from '#lib/board-filter.ts';
  import { flipMs, receive, send } from '#lib/motion.ts';
  import { board } from '#lib/state/board.svelte.ts';
  import { clock } from '#lib/state/clock.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import TaskCard from './TaskCard.svelte';

  interface Props {
    column: FilledColumn;
    index: number;
    /** The task open in the drawer; 0 when none is. */
    activeNumber: number;
  }

  let { column, index, activeNumber }: Props = $props();
</script>

<section class="column board-column" aria-label={column.title} style:--hue={column.hue}>
  <div class="column-head" title={column.hint}>
    <span class="column-no num">{String(index + 1).padStart(2, '0')}</span>
    <h2 class="column-title">
      {column.title}
      {#if column.cards.some((card) => card.running.length)}
        <span class="live-dot" title="An agent is working here"></span>
      {/if}
    </h2>
    {#if board.loaded}
      {#key column.cards.length}
        <span class="column-count num">{column.cards.length}</span>
      {/key}
    {/if}
  </div>
  <div class="cards">
    {#each column.cards as card (card.number)}
      <div
        class="slot"
        in:receive={{ key: card.number }}
        out:send={{ key: card.number }}
        animate:flip={{ duration: flipMs() }}
      >
        <TaskCard
          {card}
          repo={session.project?.repo ?? null}
          now={clock.now}
          active={activeNumber === card.number}
        />
      </div>
    {:else}
      <div class="empty">{board.loaded ? column.hint : ''}</div>
    {/each}
  </div>
</section>

<style>
  .column {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--rule);
  }

  .column-head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 8px;
    padding: 18px 18px 14px;
    border-bottom: 1px solid var(--rule);
  }

  .column-title {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0;
    font-size: 22px;
    font-weight: 800;
    font-stretch: 75%;
    line-height: 1.1;
  }

  .column-count {
    font-size: 64px;
    font-weight: 300;
    font-stretch: 62%;
    line-height: 0.75;
  }

  .live-dot {
    width: 9px;
    height: 9px;
    background: var(--text);
    animation: signal 1.2s ease-in-out infinite;
  }

  .cards {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }

  .empty {
    padding: 16px 18px;
    color: var(--text-3);
    font-size: 13px;
  }

  /* Only Tecnica and Fucina number their columns; Modernista has the figure. */
  .column-no {
    display: none;
  }

  :global([data-look='tecnica']) .column {
    border-right: 1px solid var(--border);
  }

  :global([data-look='tecnica']) .column-head {
    align-items: baseline;
    justify-content: flex-start;
    gap: 10px;
    padding: 14px 16px 10px;
    border-bottom: 1px solid var(--border);
  }

  :global([data-look='tecnica']) .column-no {
    display: inline;
    font-size: 12px;
    color: var(--text-2);
  }

  :global([data-look='tecnica']) .column-title {
    font-family: var(--font-display);
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  :global([data-look='tecnica']) .column-count {
    margin-left: auto;
    font-size: 12px;
    font-weight: 400;
    line-height: 1.5;
  }

  :global([data-look='tecnica']) .cards {
    gap: 12px;
    padding: 12px;
  }

  :global([data-look='tecnica']) .empty {
    padding: 4px;
    font-size: 12.5px;
  }

  @media (max-width: 720px) {
    .column {
      scroll-snap-align: start;
    }
  }
</style>
