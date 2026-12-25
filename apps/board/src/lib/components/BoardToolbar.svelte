<script lang="ts">
  import { Plus, Search } from '@lucide/svelte';
  import type { BoardFilter } from '#lib/board-filter.ts';
  import { BOARD_HEADING_ID } from '#lib/drawer.ts';
  import { CLOSED, isOpen } from '#lib/stages.ts';
  import { board } from '#lib/state/board.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { Lane } from '#lib/types.ts';
  import LaneChip from './LaneChip.svelte';

  interface Props {
    filter: BoardFilter;
    /** Opens the form for a new request. */
    onrequest: () => void;
  }

  let { filter = $bindable(), onrequest }: Props = $props();

  const closedCount = $derived(board.tasks.filter((card) => CLOSED.includes(card.stage)).length);
  const openCount = $derived(board.tasks.filter((card) => isOpen(card.stage)).length);

  const toggleLane = (lane: Lane) =>
    (filter.lanes = filter.lanes.includes(lane)
      ? filter.lanes.filter((item) => item !== lane)
      : [...filter.lanes, lane]);

  const canRequest = $derived(session.can('request'));
</script>

<header class="toolbar">
  <h1 class="page-title" id={BOARD_HEADING_ID} tabindex="-1">Board</h1>
  <div class="stats">
    <div class="stat">
      <span class="caps muted">Open</span>
      <span class="figure num">{openCount}</span>
    </div>
    <div class="stat">
      <span class="caps muted">Waiting on you</span>
      <span class="figure num">{board.waitingOnMe.length}</span>
    </div>
  </div>

  <div class="filters">
    <label class="search">
      <Search size={15} />
      <input bind:value={filter.query} placeholder="Filter tasks" aria-label="Filter tasks" />
    </label>
    <div class="tabs" role="group" aria-label="Show">
      <button
        class="tab"
        class:on={!filter.onlyMine}
        aria-pressed={!filter.onlyMine}
        onclick={() => (filter.onlyMine = false)}>All</button
      >
      <button
        class="tab"
        class:on={filter.onlyMine}
        aria-pressed={filter.onlyMine}
        onclick={() => (filter.onlyMine = true)}
        >Waiting on me{#if board.waitingOnMe.length}<span class="tab-count num"
            >{board.waitingOnMe.length}</span
          >{/if}</button
      >
    </div>
    {#if session.technical}
      <div class="lanes" role="group" aria-label="Risk">
        {#each ['green', 'standard', 'red'] as const as lane (lane)}
          <button
            class="tab lane"
            class:on={filter.lanes.includes(lane)}
            aria-pressed={filter.lanes.includes(lane)}
            onclick={() => toggleLane(lane)}
          >
            <LaneChip {lane} showStandard named />
          </button>
        {/each}
      </div>
    {/if}
    {#if closedCount}
      <button class="btn ghost sm" onclick={() => (filter.showClosed = !filter.showClosed)}>
        {filter.showClosed ? 'Hide' : 'Show'} closed ({closedCount})
      </button>
    {/if}
  </div>

  {#if canRequest}
    <button class="btn primary new" onclick={onrequest}>
      <Plus size={16} strokeWidth={2.5} />New request
    </button>
  {/if}
</header>

<style>
  /* The heading takes focus only when a drawer closes on a card the board does not show. */
  h1:focus-visible {
    outline: none;
  }

  /* Title, figures and the one action on top; the filters run underneath as a strip. */
  .toolbar {
    display: grid;
    grid-template-columns: auto auto minmax(0, 1fr) auto;
    grid-template-areas:
      'title stats . action'
      'filters filters filters filters';
    align-items: end;
    gap: 22px 28px;
    padding: 28px 32px 18px;
    border-bottom: 3px solid var(--rule);
  }

  .toolbar > :global(.page-title) {
    grid-area: title;
  }

  .stats {
    grid-area: stats;
    display: flex;
    gap: 28px;
  }

  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-bottom: 2px;
  }

  .stat .caps {
    font-size: 12px;
    letter-spacing: 0.1em;
  }

  .figure {
    font-size: 28px;
    font-weight: 300;
    font-stretch: 62%;
    line-height: 1;
  }

  .filters {
    grid-area: filters;
    display: flex;
    align-items: flex-end;
    gap: 14px 28px;
    flex-wrap: wrap;
  }

  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 190px;
    padding: 6px 0;
    border-bottom: 2px solid var(--rule);
    color: var(--text-2);
  }

  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    outline: none;
    color: var(--text);
    font-size: 15px;
  }

  .tabs,
  .lanes {
    display: flex;
    gap: 18px;
  }

  .lane {
    font-weight: 500;
  }

  .new {
    grid-area: action;
    height: 44px;
    padding: 0 22px;
    font-size: 15px;
  }

  /* Only Tecnica repeats the count on the tab; the others have the figure above. */
  .tab-count {
    display: none;
  }

  /* Tecnica: a ruled header strip, boxed controls, and work orders stacked on graph paper. */
  :global([data-look='tecnica']) .toolbar {
    align-items: center;
    gap: 14px 16px;
    padding: 16px 24px;
    background: var(--panel);
    border-bottom: 1.5px solid var(--rule);
  }

  :global([data-look='tecnica']) .stats {
    gap: 16px;
  }

  :global([data-look='tecnica']) .stat {
    flex-direction: row-reverse;
    gap: 6px;
    padding: 0;
    font-family: var(--font-num);
  }

  :global([data-look='tecnica']) .stat .caps {
    font-size: 13px;
    letter-spacing: 0.02em;
  }

  :global([data-look='tecnica']) .figure {
    font-size: 13px;
    font-weight: 400;
    line-height: 1.5;
    color: var(--text-2);
  }

  :global([data-look='tecnica']) .filters {
    align-items: center;
    gap: 12px 16px;
  }

  :global([data-look='tecnica']) .search {
    height: 36px;
    padding: 0 10px;
    border: 1.5px solid var(--rule);
    background: var(--bg);
  }

  :global([data-look='tecnica']) .search input {
    font-size: 14px;
  }

  :global([data-look='tecnica']) .tabs {
    gap: 0;
    border: 1.5px solid var(--rule);
  }

  :global([data-look='tecnica']) .tabs button {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 33px;
    padding: 0 14px;
    border: 0;
    background: var(--panel);
    color: var(--text);
    font-size: 13px;
  }

  :global([data-look='tecnica']) .tabs button + button {
    border-left: 1.5px solid var(--rule);
  }

  :global([data-look='tecnica']) .tabs button.on {
    background: var(--tint);
  }

  :global([data-look='tecnica']) .tab-count {
    display: inline;
    padding: 0 5px;
    background: var(--accent);
    color: var(--accent-text);
    font-weight: 400;
  }

  :global([data-look='tecnica']) .lanes {
    gap: 14px;
  }

  :global([data-look='tecnica']) .lane {
    padding: 2px 0;
    border-bottom-width: 1.5px;
    color: var(--text);
    font-size: 13px;
  }

  :global([data-look='tecnica']) .new {
    height: 36px;
    padding: 0 16px;
    font-size: 14px;
  }

  /* The strip of filters runs to the screen's edges, so the bar's sides match it in every look:
     Tecnica's own padding would otherwise outrank the phone's. */
  @media (max-width: 720px) {
    .toolbar,
    :global([data-look='tecnica']) .toolbar {
      padding-left: 16px;
      padding-right: 16px;
    }

    .toolbar {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas:
        'title action'
        'stats stats'
        'filters filters';
      gap: 14px 20px;
      padding-top: 20px;
      padding-bottom: 16px;
    }

    /* Global, so a look's own size for its titles outranks it here as on every other page. */
    :global(.toolbar .page-title) {
      font-size: 56px;
    }

    .filters {
      flex-wrap: nowrap;
      overflow-x: auto;
      margin: 0 -16px;
      padding: 0 16px 2px;
      scrollbar-width: none;
    }

    .filters > * {
      flex: none;
    }

    .new {
      height: 38px;
      padding: 0 14px;
    }

    .search {
      width: 160px;
    }
  }
</style>
