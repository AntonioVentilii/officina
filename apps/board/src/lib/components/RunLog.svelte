<script lang="ts">
  import { isActive } from '#lib/runs.ts';
  import { tick, untrack } from 'svelte';
  import { get } from '#lib/api.ts';
  import { coalesce } from '#lib/coalesce.ts';
  import { refreshesAll } from '#lib/live-events.ts';
  import { foldLog } from '#lib/run-log.ts';
  import { live } from '#lib/state/live.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { LogEntry, Run } from '#lib/types.ts';
  import RunLogEntry from './RunLogEntry.svelte';

  interface Props {
    run: Run;
  }

  let { run }: Props = $props();

  let entries = $state<LogEntry[]>([]);
  let cursor = $state('0');
  let loaded = $state(false);
  let loadError = $state<string | null>(null);
  // One read of the log at a time, so two reads never append the same page twice.
  let reading = false;
  let readAgain = false;
  let scroller: HTMLDivElement | undefined = $state();
  let follow = $state(true);

  const running = $derived(isActive(run));

  const blocks = $derived(foldLog(entries));

  const readPage = async () => {
    const page = await get<{ entries: LogEntry[]; cursor: string; more: boolean }>(
      `/api/runs/${run.id}/log?after=${cursor}`
    );
    if (page.entries.length) entries = [...entries, ...page.entries];
    cursor = page.cursor;
    loaded = true;
    loadError = null;
    if (follow) {
      await tick();
      scroller?.scrollTo({
        top: scroller.scrollHeight,
        behavior: entries.length > page.entries.length ? 'smooth' : 'auto'
      });
    }
    // A page is capped server-side; keep reading until caught up.
    return page.more;
  };

  const load = async (): Promise<void> => {
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    let more = false;
    try {
      more = await readPage();
    } catch (error) {
      if (session.expired(error)) return;
      loaded = true;
      loadError = (error as Error).message;
    } finally {
      reading = false;
    }
    if (more || readAgain) {
      readAgain = false;
      return load();
    }
  };

  const loadSoon = coalesce(() => load(), 300);

  $effect(() => {
    // Where the last page ended is no reason to start over.
    untrack(() => void load());
    return live.subscribe((event) => {
      if (refreshesAll(event) || (event.kind === 'run' && event.runId === run.id)) loadSoon();
    });
  });

  const onScroll = () => {
    if (!scroller) return;
    follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60;
  };
</script>

{#snippet tryAgain()}
  <button class="link-button" onclick={() => void load()}>Try again</button>
{/snippet}

<div class="log" bind:this={scroller} onscroll={onScroll}>
  {#if !loaded}
    <div class="skeleton"></div>
    <div class="skeleton short"></div>
  {:else if blocks.length === 0}
    <p class="faint empty">
      {#if loadError}
        Could not load the log: {loadError}
        {@render tryAgain()}
      {:else}
        {running ? 'Starting the session…' : 'No log for this run.'}
      {/if}
    </p>
  {/if}

  {#each blocks as block (block.id)}
    <RunLogEntry {block} {run} />
  {/each}
  {#if loadError && blocks.length > 0}
    <p class="faint empty">
      Could not load the rest of the log: {loadError}
      {@render tryAgain()}
    </p>
  {/if}

  {#if running && loaded}
    <div class="working"><span class="bar"></span>Working</div>
  {/if}
</div>

<style>
  /* The rail on the left carries the agent's shape at each thing it says. Every row leaves it free,
     the entries drawn by RunLogEntry.svelte too. */
  .log {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 520px;
    overflow-y: auto;
    padding: 12px 14px 16px 0;
    background: var(--code-bg);
    border-top: 1px solid var(--border);
  }

  .log > :global(*) {
    margin-left: 34px;
  }

  .empty {
    margin: 4px 0;
    font-size: 13px;
  }

  .skeleton {
    height: 14px;
    background: var(--tint);
    animation: signal 1.4s ease-in-out infinite;
  }

  .skeleton.short {
    width: 60%;
  }

  .working {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 0 0 20px;
    font-size: 11.5px;
    font-stretch: 85%;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-2);
  }

  .bar {
    width: 28px;
    height: 3px;
    background: var(--text);
    animation: signal 1.2s ease-in-out infinite;
  }
</style>
