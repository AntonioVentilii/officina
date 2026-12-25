<script lang="ts">
  import { isOpen } from '#lib/stages.ts';
  import type { TaskActions } from '#lib/state/task-actions.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import Working from './Working.svelte';

  interface Props {
    task: TaskDetail;
    actions: TaskActions;
  }

  let { task, actions }: Props = $props();

  const cancel = (event: SubmitEvent) => {
    event.preventDefault();
    const value = actions.written.cancel.trim();
    if (value) void actions.act({ type: 'cancel', reason: value }, 'Task cancelled');
  };
</script>

{#if actions.can('cancel') && isOpen(task.stage)}
  {#if actions.mode === 'cancel'}
    <form class="cancel" onsubmit={cancel}>
      <textarea
        class="field"
        bind:value={actions.written.cancel}
        rows="2"
        placeholder="Why is this cancelled?"
        aria-label="Why it is cancelled"></textarea>
      {#if actions.work}
        <Working work={actions.work} />
      {:else}
        <div class="buttons">
          <button type="button" class="btn ghost" onclick={() => (actions.mode = null)}
            >Keep it</button
          >
          <button class="btn danger" disabled={!actions.written.cancel.trim()}>Cancel task</button>
        </div>
      {/if}
    </form>
  {:else if !actions.busy}
    <div class="cancel-row">
      <button class="link" onclick={() => (actions.mode = 'cancel')}>Cancel this task</button>
    </div>
  {/if}
{/if}

<style>
  .cancel {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 12px;
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    flex-wrap: wrap;
  }

  .cancel-row {
    display: flex;
    justify-content: flex-end;
    margin-top: 8px;
  }

  .link {
    border: 0;
    background: none;
    padding: 2px 0;
    font-size: 12.5px;
    color: var(--text-3);
  }

  .link:hover {
    color: var(--danger);
    text-decoration: underline;
  }
</style>
