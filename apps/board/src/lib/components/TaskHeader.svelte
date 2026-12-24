<script lang="ts">
  import { ExternalLink, GitPullRequest, X } from '@lucide/svelte';
  import { STAGE_LABELS } from '#lib/stages.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import LaneChip from './LaneChip.svelte';
  import StageTrack from './StageTrack.svelte';

  interface Props {
    task: TaskDetail;
    onclose: () => void;
  }

  let { task, onclose }: Props = $props();
</script>

<header>
  <div class="bar">
    <span class="number caps num">#{task.number}</span>
    <span class="pill">{STAGE_LABELS[task.stage]}</span>
    <LaneChip lane={task.lane} showStandard named />
    <span class="spacer"></span>
    {#if session.technical && task.pullRequestUrl}
      <a class="btn sm" href={task.pullRequestUrl} target="_blank" rel="noopener noreferrer">
        <GitPullRequest size={13} />#{task.pullRequest}<ExternalLink size={11} />
      </a>
    {/if}
    <button class="btn ghost icon close" onclick={onclose} aria-label="Close"
      ><X size={17} /></button
    >
  </div>
  <h1 id="task-{task.number}-title">{task.title}</h1>
  <div class="track"><StageTrack stage={task.stage} working={task.running.length > 0} /></div>
</header>

<style>
  header {
    padding: 18px 28px 22px;
    border-bottom: 3px solid var(--rule);
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .number {
    font-size: 12px;
    font-weight: 800;
  }

  .bar > :global(.lane) {
    font-size: 13px;
  }

  .spacer {
    flex: 1;
  }

  h1 {
    margin: 14px 0 22px;
    font-size: 36px;
    font-weight: 800;
    font-stretch: 75%;
    line-height: 1.02;
    letter-spacing: -0.01em;
  }

  :global([data-look='tecnica']) header {
    padding: 16px 28px 20px;
    background: var(--panel);
    border-bottom-width: 1.5px;
  }

  :global([data-look='tecnica']) .number {
    font-weight: 400;
  }

  :global([data-look='tecnica']) h1 {
    margin: 12px 0 20px;
    font-size: 24px;
    font-weight: 600;
    font-stretch: normal;
    line-height: 1.25;
    letter-spacing: 0;
  }

  /* Tecnica's own padding would otherwise outrank the phone's. */
  @media (max-width: 720px) {
    header,
    :global([data-look='tecnica']) header {
      padding-left: 16px;
      padding-right: 16px;
    }

    /* A full line wraps beside the button that closes the task, which nothing may push away. */
    .bar {
      position: relative;
      flex-wrap: wrap;
      row-gap: 8px;
      padding-right: 44px;
    }

    .close {
      position: absolute;
      top: 0;
      right: 0;
    }

    h1 {
      font-size: 28px;
    }
  }
</style>
