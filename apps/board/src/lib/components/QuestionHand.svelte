<script lang="ts">
  import type { TaskActions } from '#lib/state/task-actions.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';

  interface Props {
    task: TaskDetail;
    actions: TaskActions;
  }

  let { task, actions }: Props = $props();

  /** The select's value before anyone is picked. */
  const NOBODY = '';

  let picked = $state(NOBODY);
  /** Nobody again once a reload leaves out whoever was picked: someone else may have handed it to them. */
  const to = $derived(task.blocked?.handTo.find((member) => member.id === picked));

  const hand = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!to) return;
    await actions.act(
      { type: 'hand_question', memberId: to.id },
      `Handed to ${to.name}; it waits on them now`
    );
    picked = NOBODY;
  };
</script>

{#if task.blocked?.handTo.length}
  <form class="hand" onsubmit={hand}>
    <label for="task-{task.number}-hand">Hand it to</label>
    <select
      id="task-{task.number}-hand"
      class="field"
      bind:value={() => to?.id ?? NOBODY, (id) => (picked = id)}
      disabled={actions.busy}
    >
      <option value={NOBODY}>Choose a member</option>
      {#each task.blocked.handTo as member (member.id)}
        <option value={member.id}>{member.name}</option>
      {/each}
    </select>
    <button class="btn" disabled={actions.busy || !to}>Hand on</button>
  </form>
{/if}

<style>
  .hand {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    margin-top: 12px;
    font-size: 13px;
  }

  label {
    font-weight: 600;
  }

  select {
    width: auto;
  }
</style>
