<script lang="ts">
  import { Radio } from '@lucide/svelte';
  import { session } from '#lib/state/session.svelte.ts';
  import type { TaskActions } from '#lib/state/task-actions.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import AgentAvatar from './AgentAvatar.svelte';
  import Working from './Working.svelte';

  interface Props {
    task: TaskDetail;
    actions: TaskActions;
    onwatch: () => void;
  }

  let { task, actions, onwatch }: Props = $props();
</script>

<section class="action-panel next agent">
  <div class="head">
    {#if task.running.length}
      <span class="agents">
        {#each task.running as agent (agent.role)}<AgentAvatar
            role={agent.role}
            label={agent.label}
            running
            size={30}
          />{/each}
      </span>
    {:else}
      <span class="idle"><Radio size={18} /></span>
    {/if}
    <div class="grow">
      <div class="kicker caps">Agents</div>
      <div class="label">{task.waitingOn.label}</div>
    </div>
    {#if actions.can('submit') && !actions.busy}
      <button class="btn ghost" onclick={() => actions.submitAsIs()}>Submit as is</button>
    {/if}
    {#if session.technical && task.running.length}
      <button class="btn" onclick={onwatch}>Watch live</button>
    {/if}
  </div>
  {#if actions.work && actions.mode !== 'cancel'}<Working work={actions.work} />{/if}
</section>

<style>
  .agents {
    display: inline-flex;
    gap: 4px;
  }

  .idle {
    color: var(--text-3);
  }
</style>
