<script lang="ts">
  import { TaskActions } from '#lib/state/task-actions.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import ActionAgents from './ActionAgents.svelte';
  import ActionGate from './ActionGate.svelte';
  import ActionMerge from './ActionMerge.svelte';
  import ActionQuestion from './ActionQuestion.svelte';
  import CancelTask from './CancelTask.svelte';
  import './action-panel.css';

  interface Props {
    task: TaskDetail;
    /** Reloads the task; says whether the reload landed. */
    onchanged: () => Promise<boolean>;
    onwatch: () => void;
  }

  let { task, onchanged, onwatch }: Props = $props();

  const actions = new TaskActions(
    () => task,
    () => onchanged()
  );
</script>

{#if task.blocked}
  <ActionQuestion {task} blocked={task.blocked} {actions} {onchanged} />
{:else if task.waitingOn.kind === 'agent'}
  <ActionAgents {task} {actions} {onwatch} />
{:else if task.waitingOn.kind === 'github'}
  <ActionMerge {task} busy={actions.busy} />
{:else if task.waitingOn.kind === 'people'}
  <ActionGate {task} {actions} />
{/if}

<CancelTask {task} {actions} />
