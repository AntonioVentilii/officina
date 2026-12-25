<script lang="ts">
  import { ago, dateTime } from '#lib/format.ts';
  import { timelineItems } from '#lib/timeline.ts';
  import type { Comment, TaskEvent } from '#lib/types.ts';
  import AgentAvatar from './AgentAvatar.svelte';
  import Markdown from './Markdown.svelte';
  import MemberAvatar from './MemberAvatar.svelte';
  import ViaApp from './ViaApp.svelte';
  import { clock } from '#lib/state/clock.svelte.ts';

  interface Props {
    events: readonly TaskEvent[];
    comments: readonly Comment[];
  }

  let { events, comments }: Props = $props();

  const join = (parts: readonly string[]) =>
    parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

  const items = $derived(timelineItems(events, comments));

  /** Officina records a review left on GitHub, in the words of whoever wrote it there. */
  const typedByPerson = ({ actorKind, payload }: TaskEvent) =>
    actorKind === 'member' || payload.reviewer === 'github';
</script>

<ol class="timeline">
  {#each items as item (item.kind === 'event' ? `e${item.event.id}` : `c${item.comment.id}`)}
    {#if item.kind === 'comment'}
      <li class="comment">
        <span class="rail"><MemberAvatar name={item.comment.author} size={24} /></span>
        <div class="bubble">
          <div class="meta">
            <strong>{item.comment.author}</strong>
            <ViaApp via={item.comment.via} />
            <time class="faint" datetime={item.at} title={dateTime(item.at)}
              >{ago(item.at, clock.now)}</time
            >
          </div>
          <Markdown source={item.comment.body} typed={item.comment.authorKind === 'member'} />
        </div>
      </li>
    {:else}
      <li class="event">
        <span class="rail">
          {#if item.event.actorKind === 'agent'}
            <AgentAvatar role={item.event.actorRole ?? ''} label={item.event.actor} size={20} />
          {:else if item.event.actorKind === 'member'}
            <MemberAvatar name={item.event.actor} size={20} />
          {:else}
            <span class="engine"></span>
          {/if}
        </span>
        <div class="line">
          <span
            ><strong>{item.event.actor}</strong>
            <ViaApp via={item.event.via} />
            {join(item.texts)}</span
          >
          <time class="faint" datetime={item.at} title={dateTime(item.at)}
            >{ago(item.at, clock.now)}</time
          >
          {#each item.details as extra, index (index)}
            <details class="more">
              <summary>Details</summary>
              <Markdown source={extra} typed={typedByPerson(item.event)} />
            </details>
          {/each}
        </div>
      </li>
    {/if}
  {/each}
</ol>

<style>
  .timeline {
    position: relative;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .timeline::before {
    content: '';
    position: absolute;
    top: 8px;
    bottom: 8px;
    left: 11px;
    width: 1px;
    background: var(--rule);
  }

  li {
    position: relative;
    display: flex;
    gap: 14px;
    padding: 7px 0;
  }

  .rail {
    display: grid;
    place-items: start center;
    flex: none;
    width: 24px;
    z-index: 1;
    background: var(--bg);
  }

  /* Officina itself: a short bar across the rail, neither a person nor an agent. */
  .engine {
    width: 12px;
    height: 3px;
    margin-top: 9px;
    background: var(--text);
  }

  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: 10px;
    font-size: 13px;
    color: var(--text-2);
    padding-top: 1px;
  }

  .line strong {
    color: var(--text);
    font-weight: 700;
  }

  time {
    font-size: 12px;
    font-stretch: 85%;
    letter-spacing: 0.04em;
  }

  .more {
    flex-basis: 100%;
    margin-top: 4px;
  }

  .more summary {
    cursor: pointer;
    font-size: 11.5px;
    font-stretch: 85%;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-2);
  }

  .more :global(.md) {
    margin-top: 6px;
    padding: 2px 0 2px 12px;
    border-left: 2px solid var(--rule);
    font-size: 13px;
  }

  .bubble {
    flex: 1;
    min-width: 0;
    padding: 10px 0 12px;
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
  }

  .bubble .meta {
    display: flex;
    gap: 10px;
    align-items: baseline;
    margin-bottom: 4px;
    font-size: 13px;
  }
</style>
