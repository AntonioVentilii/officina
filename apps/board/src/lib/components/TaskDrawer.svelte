<script lang="ts">
  import { onDestroy } from 'svelte';
  import { isActive } from '#lib/runs.ts';
  import { goto } from '$app/navigation';
  import { ApiError, get } from '#lib/api.ts';
  import { coalesce } from '#lib/coalesce.ts';
  import { closesDrawer, focusAfterDrawer } from '#lib/drawer.ts';
  import { inertAround } from '#lib/inert.ts';
  import { keepFocus } from '#lib/keep-focus.ts';
  import { latestOnly } from '#lib/latest.ts';
  import { refreshesTask } from '#lib/live-events.ts';
  import { board } from '#lib/state/board.svelte.ts';
  import { live } from '#lib/state/live.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import { toasts } from '#lib/state/toasts.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import ActionPanel from './ActionPanel.svelte';
  import CommentForm from './CommentForm.svelte';
  import StageStamp from './StageStamp.svelte';
  import TaskHeader from './TaskHeader.svelte';
  import TaskOverview from './TaskOverview.svelte';
  import TaskPlan from './TaskPlan.svelte';
  import TaskRuns from './TaskRuns.svelte';
  import Timeline from './Timeline.svelte';

  interface Props {
    number: number;
  }

  let { number }: Props = $props();

  type Tab = 'overview' | 'spec' | 'agents' | 'activity';
  let tab = $state<Tab>('overview');
  let task = $state<TaskDetail | null>(null);
  let missing = $state(false);
  let specVersion = $state<number | null>(null);
  let openRuns = $state<Record<string, boolean>>({});
  let comment = $state('');
  let sending = $state(false);

  // A slow answer, or one for a task or project no longer shown, must not replace a newer one.
  const latest = latestOnly();

  /** Whether the task was closed: what was on its way then loads nothing, and says nothing over the board. */
  let closed = false;
  onDestroy(() => {
    closed = true;
    latest();
  });
  const loadsFrom = () => (closed ? null : session.projectId);

  /** Loads the task; says whether this load is the one now shown. */
  const load = async (): Promise<boolean> => {
    const newer = latest();
    const projectId = loadsFrom();
    if (!projectId) return false;
    try {
      const next = await get<TaskDetail>(`/api/projects/${projectId}/tasks/${number}`);
      if (newer()) return false;
      // Running sessions open themselves the first time they appear.
      for (const run of next.runs) {
        if (isActive(run) && !(run.id in openRuns)) openRuns[run.id] = true;
      }
      task = next;
      return true;
    } catch (error) {
      if (newer()) return false;
      if (error instanceof ApiError && error.status === 404) missing = true;
      else toasts.show('error', (error as Error).message);
      return false;
    }
  };

  const loadSoon = coalesce(() => load(), 250);

  $effect(() => {
    void load();
    return live.subscribe((event) => {
      if (refreshesTask(event, session.projectId, number)) loadSoon();
    });
  });

  // The board is drawn again on the way back, so focus is found there again, not kept from before.
  const close = () => {
    // The page's own number ends with the page.
    const left = number;
    void goto('/', { reset: false }).then(() => focusAfterDrawer(document, left)?.focus());
  };

  let layer: HTMLDivElement | undefined = $state();
  let dialog: HTMLDivElement | undefined = $state();

  // A modal dialog: focus moves into it, and everything behind it is inert while it is open.
  $effect(() => {
    if (!layer) return;
    dialog?.focus();
    return inertAround(layer);
  });

  const onKey = (event: KeyboardEvent) => {
    if (closesDrawer(event.key, event.target instanceof Element ? event.target : null)) close();
  };

  const canComment = $derived(task?.actions.includes('comment') ?? false);

  type TabEntry = readonly [Tab, string, string | number | null];
  // Agent runs quote the code, so they are for maintainers and owners; the API sends none otherwise.
  const tabs = $derived<readonly TabEntry[]>(
    task
      ? [
          ['overview', 'Summary', null],
          [
            'spec',
            task.specs.at(-1)?.split ? 'Proposed split' : 'Plan',
            task.specs.length > 1 ? `v${task.specs.at(-1)?.version}` : null
          ],
          ['activity', 'Activity', task.comments.length || null],
          ...(session.technical
            ? ([['agents', 'Agent runs', task.runs.length || null]] as const)
            : [])
        ]
      : []
  );

  const watch = () => {
    tab = 'agents';
    for (const run of task?.runs ?? []) if (isActive(run)) openRuns[run.id] = true;
  };

  const onChanged = () => {
    void board.refresh();
    return load();
  };
</script>

<svelte:window onkeydown={onKey} />

<div class="layer" bind:this={layer}>
  <div class="backdrop" onclick={close} aria-hidden="true"></div>

  <div
    class="drawer"
    bind:this={dialog}
    role="dialog"
    aria-modal="true"
    aria-label="Task {number}"
    aria-labelledby={task ? `task-${number}-title` : undefined}
    tabindex="-1"
  >
    {#if missing}
      <div class="missing">
        <p>Task {number} does not exist in this project.</p>
        <button class="btn" onclick={close}>Back to the board</button>
      </div>
    {:else if !task}
      <div class="loading">
        <div class="sk w30"></div>
        <div class="sk w80 tall"></div>
        <div class="sk w100"></div>
      </div>
    {:else}
      <TaskHeader {task} onclose={close} />
      <StageStamp number={task.number} stage={task.stage} />

      <div class="scroll">
        <div class="next" {@attach keepFocus}>
          <ActionPanel {task} onchanged={onChanged} onwatch={watch} />
        </div>

        <nav class="tabs" aria-label="Task sections">
          {#each tabs as [id, label, badge] (id)}
            <button
              class="tab"
              class:on={tab === id}
              onclick={() => (tab = id)}
              aria-current={tab === id ? 'page' : undefined}
            >
              {label}{#if badge}<span class="count num">{badge}</span>{/if}
            </button>
          {/each}
        </nav>

        <div class="content">
          {#if tab === 'overview'}
            <TaskOverview {task} onchecked={() => void load()} />
          {:else if tab === 'spec'}
            <TaskPlan specs={task.specs} bind:version={specVersion} />
          {:else if tab === 'agents'}
            <TaskRuns {task} bind:openRuns onchanged={onChanged} />
          {:else}
            <Timeline events={task.events} comments={task.comments} />
            {#if canComment}
              <CommentForm {number} bind:comment bind:sending onsent={load} />
            {/if}
          {/if}
        </div>
      </div>
    {/if}
  </div>
</div>

<style>
  .layer {
    display: contents;
  }

  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 20;
    background: var(--backdrop);
    animation: fade 0.2s var(--ease);
  }

  .drawer {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 21;
    display: flex;
    flex-direction: column;
    width: min(780px, 100vw);
    background: var(--bg);
    border-left: 1px solid var(--rule);
    animation: enter 0.28s var(--ease);
  }

  /* Focus lands on the panel itself when it opens; its controls show their own focus. */
  .drawer:focus-visible {
    outline: none;
  }

  .scroll {
    flex: 1;
    overflow-y: auto;
  }

  .next {
    padding: 22px 28px 6px;
  }

  .tabs {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    gap: 22px;
    padding: 14px 28px 0;
    background: var(--bg);
    border-bottom: 1px solid var(--rule);
  }

  .tabs button {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    padding: 6px 0 8px;
    margin-bottom: -1px;
  }

  .count {
    font-weight: 300;
    font-stretch: 75%;
    font-size: 15px;
  }

  .content {
    padding: 22px 28px 48px;
  }

  .loading,
  .missing {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 28px;
  }

  .sk {
    height: 14px;
    background: var(--tint);
    animation: signal 1.4s ease-in-out infinite;
  }

  .sk.tall {
    height: 32px;
  }

  .w30 {
    width: 30%;
  }

  .w80 {
    width: 80%;
  }

  .w100 {
    width: 100%;
    height: 120px;
  }

  /* Tecnica: the task is a drawing sheet, a ruled header over the paper. */
  :global([data-look='tecnica']) .drawer {
    border-left-width: 1.5px;
  }

  :global([data-look='tecnica']) .tabs {
    background: var(--bg);
    border-bottom-width: 1.5px;
  }

  :global([data-look='tecnica']) .tabs button {
    font-family: var(--font-display);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    font-size: 13px;
  }

  :global([data-look='tecnica']) .count {
    font-family: var(--font-num);
    font-weight: 400;
    font-size: 12px;
  }

  @keyframes enter {
    from {
      transform: translateX(32px);
      opacity: 0;
    }
  }

  @keyframes fade {
    from {
      opacity: 0;
    }
  }

  @media (max-width: 720px) {
    .next,
    .content {
      padding-left: 16px;
      padding-right: 16px;
    }

    .tabs {
      padding: 10px 16px 0;
      overflow-x: auto;
    }
  }
</style>
