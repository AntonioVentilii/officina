<script lang="ts">
  import { ago, dateTime, money } from '#lib/format.ts';
  import { clock } from '#lib/state/clock.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import LaneChip from './LaneChip.svelte';

  interface Props {
    task: TaskDetail;
  }

  let { task }: Props = $props();

  const cost = $derived(task.runs.reduce((sum, run) => sum + (run.costCents ?? 0), 0));
</script>

<dl class="facts">
  <dt class="narrow-caps">Opened</dt>
  <dd title={dateTime(task.createdAt)}>{ago(task.createdAt, clock.now)}</dd>
  <dt class="narrow-caps">In this stage</dt>
  <dd>since {ago(task.stageSince, clock.now)}</dd>
  <dt class="narrow-caps">Risk</dt>
  <dd><LaneChip lane={task.lane} showStandard named /></dd>
  <dt class="narrow-caps">Changes what people see</dt>
  <dd>{task.userVisible ? 'Yes' : 'No'}</dd>
  {#if task.pullRequestUrl}
    <dt class="narrow-caps">Pull request</dt>
    <dd>
      <a class="link" href={task.pullRequestUrl} target="_blank" rel="noopener noreferrer"
        >#{task.pullRequest} on GitHub</a
      >
    </dd>
  {/if}
  {#if task.learningPullRequests.length}
    <dt class="narrow-caps">Learning pull requests</dt>
    <dd>
      {#each task.learningPullRequests as pr, index (pr.number)}{#if index},
        {/if}<a class="link" href={pr.url} target="_blank" rel="noopener noreferrer">#{pr.number}</a
        >
        {pr.state}{/each}
    </dd>
  {/if}
  {#if session.technical}
    <dt class="narrow-caps">Agent cost</dt>
    <dd class="num">{money(cost) || '$0.00'}</dd>
  {/if}
  {#if task.fixRounds}
    <dt class="narrow-caps">Fix rounds</dt>
    <dd>{task.fixRounds}</dd>
  {/if}
  {#if task.headSha && task.repo}
    <dt class="narrow-caps">Head commit</dt>
    <dd>
      <a
        class="mono link"
        href="https://github.com/{task.repo}/commit/{task.headSha}"
        target="_blank"
        rel="noopener noreferrer"
      >
        {task.headSha.slice(0, 7)}
      </a>
    </dd>
  {/if}
</dl>

<style>
  .facts {
    display: grid;
    grid-template-columns: 180px 1fr;
    margin: 0;
    font-size: 13.5px;
  }

  dt,
  dd {
    padding: 8px 0;
    border-bottom: 1px solid var(--border);
  }

  dt {
    color: var(--text-2);
  }

  dd {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0;
  }

  .link {
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  :global([data-look='tecnica']) dt {
    font-size: 11px;
    font-stretch: normal;
    letter-spacing: 0.02em;
    font-family: var(--font-num);
  }

  @media (max-width: 720px) {
    .facts {
      grid-template-columns: 120px 1fr;
    }
  }
</style>
