<script lang="ts">
  import { isActive } from '#lib/runs.ts';
  import { ChevronRight, ExternalLink } from '@lucide/svelte';
  import { duration, money, tokenParts } from '#lib/format.ts';
  import { STAGE_LABELS } from '#lib/stages.ts';
  import { clock } from '#lib/state/clock.svelte.ts';
  import type { Run, Stage } from '#lib/types.ts';
  import AgentAvatar from './AgentAvatar.svelte';
  import RunLog from './RunLog.svelte';

  interface Props {
    run: Run;
    open?: boolean;
    showTask?: boolean;
  }

  let { run, open = $bindable(false), showTask = false }: Props = $props();

  const running = $derived(isActive(run));

  const STATUS = {
    running: { label: 'Running', tone: 'accent' },
    succeeded: { label: 'Done', tone: 'ok' },
    failed: { label: 'Failed', tone: 'danger' },
    cancelled: { label: 'Cancelled', tone: '' }
  } as const;
</script>

<!-- Two lines, so every value shows without crowding the name: the agent and what it did, then
     where, which model and the tokens. Status, time and cost sit in fixed columns, so they line up
     from one run to the next whatever the details below say. -->
<div class="run" class:open class:running>
  <div class="head">
    <button class="toggle" onclick={() => (open = !open)} aria-expanded={open}>
      <ChevronRight size={14} class="chev" />
      <AgentAvatar role={run.role} label={run.label} {running} size={26} />
      <span class="what">
        <span class="title">
          {run.label}
          {#if showTask}<span class="faint">on</span>
            <span class="task">#{run.taskNumber} {run.taskTitle}</span>{/if}
        </span>
        <span class="details">
          <span class="sub caps" title={run.model?.reason}>
            <span class="part">{STAGE_LABELS[run.stage as Stage] ?? run.stage}</span>
            · <span class="part">v{run.agentVersion}</span>
            {#if run.model}· <span class="part">{run.model.id} {run.model.effort}</span>{/if}
          </span>
          {#if run.tokens}
            <span class="tokens faint num" title="Tokens the session used">
              {#each tokenParts(run.tokens) as part, index (index)}{index ? ' · ' : ''}<span
                  class="part">{part}</span
                >{/each}
            </span>
          {/if}
        </span>
      </span>
      <span class="meta">
        <span class="status">
          <span class="pill {STATUS[run.status].tone}">
            {#if running}<span class="dot"></span>{/if}{STATUS[run.status].label}
          </span>
        </span>
        <span class="time faint num">{duration(run.startedAt, run.finishedAt, clock.now)}</span>
        <span class="cost faint num">{money(run.costCents)}</span>
      </span>
    </button>
    {#if run.consoleUrl}
      <a
        class="console btn ghost icon sm"
        href={run.consoleUrl}
        target="_blank"
        rel="noopener noreferrer"
        title="Open the session in the Claude Console"
      >
        <ExternalLink size={13} />
      </a>
    {:else}
      <span class="console" aria-hidden="true"></span>
    {/if}
  </div>
  {#if open}
    <RunLog {run} />
  {/if}
</div>

<style>
  /* The row's own room says how its columns lie: beside the sidebar it can be a phone's. */
  .run {
    container-type: inline-size;
    border-bottom: 1px solid var(--border);
  }

  .run.open {
    border-bottom-color: var(--rule);
  }

  .head,
  .toggle {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .head {
    position: relative;
    padding-right: 4px;
  }

  /* Opens and closes the log. The link to the session sits beside it, in a column of its own. */
  .toggle {
    flex: 1;
    min-width: 0;
    padding: 12px 0;
    border: 0;
    background: none;
    text-align: left;
  }

  .head:hover {
    background: var(--hover);
  }

  .head :global(.chev) {
    flex: none;
    color: var(--text-2);
    transition: transform 0.15s;
  }

  .open .head :global(.chev) {
    transform: rotate(90deg);
  }

  .what {
    display: flex;
    flex-direction: column;
    gap: 3px;
    flex: 1;
    min-width: 0;
    line-height: 1.3;
  }

  .title {
    font-size: 14px;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .task {
    font-weight: 500;
  }

  /* The second line breaks between its two parts first, so a narrow row keeps each one whole. */
  .details {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 14px;
  }

  .sub {
    font-size: 11px;
    color: var(--text-2);
  }

  .tokens {
    font-size: 12px;
    font-stretch: 85%;
  }

  /* Each piece stays whole ("claude-opus-5-5 medium"); a line breaks between pieces. */
  .part {
    white-space: nowrap;
  }

  /* Fixed columns, the same on every run: the longest status, a duration, a cost. */
  .meta {
    flex: none;
    display: grid;
    grid-template-columns: 92px 56px 60px;
    align-items: center;
    column-gap: 12px;
  }

  .console {
    flex: none;
    width: 28px;
  }

  .pill .dot {
    width: 7px;
    height: 7px;
    background: currentColor;
    animation: signal 1.2s ease-in-out infinite;
  }

  .time,
  .cost {
    font-size: 12.5px;
    font-stretch: 85%;
    text-align: right;
    white-space: nowrap;
  }

  /* A narrow row puts the columns under the details, still in the same order, after the avatar. */
  @container (max-width: 608px) {
    .toggle {
      flex-wrap: wrap;
      row-gap: 6px;
    }

    .meta {
      width: 100%;
      padding-left: 64px;
      grid-template-columns: auto auto 1fr;
      justify-items: start;
    }

    /* The link ends the line of the columns, which is as tall as it is. */
    .console {
      position: absolute;
      right: 4px;
      bottom: 12px;
    }

    .head:has(a.console) .meta {
      min-height: 28px;
    }
  }
</style>
