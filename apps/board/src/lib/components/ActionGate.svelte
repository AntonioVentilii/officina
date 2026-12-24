<script lang="ts">
  import { CircleCheck, UserRound } from '@lucide/svelte';
  import { stillOpen } from '#lib/checklist.ts';
  import { look } from '#lib/state/look.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { TaskActions } from '#lib/state/task-actions.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import HandIn from './HandIn.svelte';
  import ProposalNotice from './ProposalNotice.svelte';
  import Working from './Working.svelte';

  interface Props {
    task: TaskDetail;
    actions: TaskActions;
  }

  let { task, actions }: Props = $props();

  const gate = $derived(
    task.stage === 'spec_review' ? 'spec' : task.stage === 'verifying' ? 'result' : null
  );
  /** The plan at review is a proposed split: approving it opens its sub-tasks. */
  const split = $derived(gate === 'spec' && Boolean(task.specs.at(-1)?.split));
  const approvesOnGitHub = $derived(
    gate === 'result' && Boolean(session.me?.github) && Boolean(task.pullRequest)
  );

  /** Items of the checklist that are not ok yet, said before a "Looks good" passes over them. */
  const open = $derived(gate === 'result' && task.checklist ? stillOpen(task.checklist) : '');
  /** The approve button's label as shown, which the notice of an approval Claude proposed names. */
  const approveLabel = $derived(
    gate === 'spec'
      ? split
        ? 'Approve split'
        : 'Approve plan'
      : actions.confirming
        ? 'Approve anyway'
        : approvesOnGitHub
          ? 'Looks good, approve on GitHub'
          : 'Looks good'
  );

  const approve = () => {
    if (open && !actions.confirming) {
      actions.confirming = true;
      return;
    }
    actions.confirming = false;
    void actions.act(
      { type: 'approve' },
      gate === 'result'
        ? 'Checked'
        : split
          ? 'Split approved; its sub-tasks open'
          : 'Plan approved; it goes to build'
    );
  };

  const PLACEHOLDERS = {
    changes: 'What should change? The agent works from exactly this.',
    decline: 'Why is this declined? The requester sees it.'
  };

  /** A paused task asks nothing of anyone until it is resumed, as its card says too. */
  const yourTurn = $derived(task.waitingOn.me && !task.paused && !actions.busy);

  /** The form open in place of the buttons, if it is one of this section's. */
  const writing = $derived(
    actions.mode === 'changes' || actions.mode === 'decline' ? actions.mode : null
  );

  const submitMode = (event: SubmitEvent) => {
    event.preventDefault();
    const value = writing && actions.written[writing].trim();
    if (!value) return;
    if (writing === 'changes')
      void actions.act({ type: 'changes', note: value }, 'Sent back with your notes');
    else void actions.act({ type: 'decline', reason: value }, 'Request declined');
  };
</script>

<section class="action-panel next people" class:mine={yourTurn}>
  <div class="head">
    {#if yourTurn}<strong class="you-word"
        >{look.current === 'tecnica' ? 'Your turn' : 'You'}</strong
      >{:else}<UserRound size={18} />{/if}
    <div class="grow">
      <div class="label">{task.waitingOn.label}</div>
      {#if task.approval}
        <div class="approval faint">
          {#if task.approval.approvedBy.length}Approved by {task.approval.approvedBy.join(
              ', '
            )}.{/if}
          {#if task.approval.waived.length}Waived, nobody holds the role yet: {task.approval.waived.join(
              ', '
            )}.{/if}
        </div>
      {/if}
    </div>
  </div>

  {#if actions.work && actions.mode !== 'cancel'}<Working work={actions.work} />{/if}
  <!-- Hidden, not removed, while at work: a hand-in that fails keeps what was written in it. -->
  <div class="controls" class:away={actions.busy}>
    {#if writing}
      <form onsubmit={submitMode}>
        <textarea
          class="field"
          bind:value={actions.written[writing]}
          rows="4"
          placeholder={PLACEHOLDERS[writing]}></textarea>
        <div class="buttons">
          <button type="button" class="btn ghost" onclick={() => (actions.mode = null)}>Back</button
          >
          <button class="btn primary" disabled={!actions.written[writing].trim()}>
            {writing === 'changes' ? 'Send back' : 'Decline'}
          </button>
        </div>
      </form>
    {:else}
      <div class="buttons">
        {#if actions.can('accept')}
          <button class="btn ghost" onclick={() => (actions.mode = 'decline')}>Decline</button>
          <button
            class="btn primary"
            onclick={() =>
              actions.act({ type: 'accept' }, 'Accepted; an agent writes the plan next')}
          >
            Accept
          </button>
        {/if}
        {#if actions.can('hand_in')}
          <HandIn
            number={task.number}
            branch={task.branch}
            send={(request) => actions.send('hand_in', request)}
          />
        {/if}
        {#if actions.can('hand_back')}
          <button
            class="btn ghost"
            onclick={() =>
              actions.act({ type: 'release' }, 'Handed back; it waits to be built again')}
          >
            Hand the build back
          </button>
        {/if}
        {#if actions.can('claim')}
          <button
            class="btn primary"
            onclick={() => actions.act({ type: 'claim' }, 'Claimed; you build it')}
          >
            Claim the build
          </button>
        {/if}
        {#if actions.can('changes') && gate}
          <button class="btn" onclick={() => (actions.mode = 'changes')}>Ask for changes</button>
        {/if}
        {#if actions.can('keep_whole')}
          <button
            class="btn"
            onclick={() => actions.act({ type: 'keep_whole' }, 'Kept as one task')}
          >
            Keep as one task
          </button>
        {/if}
        {#if actions.can('approve') && gate}
          {#if task.proposal}
            <ProposalNotice
              proposal={task.proposal}
              approve={approveLabel}
              ondiscard={() => actions.act({ type: 'discard_proposal' }, 'Proposal discarded')}
            />
          {/if}
          {#if actions.confirming}
            <span class="confirm">
              Still open: {open}. They show as such on the pull request.
              <button class="btn ghost" onclick={() => (actions.confirming = false)}>Back</button>
            </span>
          {/if}
          <button class="btn primary" onclick={approve}>
            <CircleCheck size={15} />{approveLabel}
          </button>
        {/if}
      </div>
    {/if}
  </div>
</section>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    flex-wrap: wrap;
  }

  /* The buttons stay where they are, in the section's own layout, and step aside while at work. */
  .controls {
    display: contents;
  }

  .away {
    display: none;
  }

  .confirm {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text-2);
  }
</style>
