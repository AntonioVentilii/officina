<script lang="ts">
  import { ago, dateTime } from '#lib/format.ts';
  import { board } from '#lib/state/board.svelte.ts';
  import { clock } from '#lib/state/clock.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import ApprovalPlan from './ApprovalPlan.svelte';
  import Checklist from './Checklist.svelte';
  import LearningCard from './LearningCard.svelte';
  import Markdown from './Markdown.svelte';
  import MemberAvatar from './MemberAvatar.svelte';
  import TaskFacts from './TaskFacts.svelte';
  import TaskPeople from './TaskPeople.svelte';
  import ViaApp from './ViaApp.svelte';

  interface Props {
    task: TaskDetail;
    /** Reloads the task once an item of its checklist was checked. */
    onchecked: () => void;
  }

  let { task, onchecked }: Props = $props();

  const learned = $derived(board.learnings.filter((item) => item.taskNumber === task.number));
</script>

{#if task.request}
  <section>
    <h3 class="caps">Request</h3>
    <div class="request">
      <div class="who">
        <MemberAvatar name={task.request.author} size={22} />
        <strong>{task.request.author}</strong>
        <ViaApp via={task.request.via} />
        <time class="faint" title={dateTime(task.request.at)}
          >{ago(task.request.at, clock.now)}</time
        >
      </div>
      <!-- Officina writes the request of a sub-task, from the words of the agent that split it. -->
      <Markdown source={task.request.body} typed={task.request.authorKind === 'member'} />
    </div>
  </section>
{/if}

<section>
  <h3 class="caps">People</h3>
  <TaskPeople people={task.people} guards={task.guards} />
</section>

{#if task.allowance}
  {@const allowance = task.allowance}
  <section>
    <h3 class="caps">Size allowed</h3>
    <p>
      Up to <strong class="num">{allowance.lines}</strong> lines in the {allowance.lane} lane for this
      task, allowed by {allowance.by}{#if allowance.at},
        <time class="faint" title={dateTime(allowance.at)}>{ago(allowance.at, clock.now)}</time
        >{/if}. Every other task keeps the lane's limit.
    </p>
  </section>
{/if}

{#if task.checklist?.checklist?.length && (task.stage === 'verifying' || session.technical)}
  <section>
    <h3 class="caps">What to check</h3>
    <Checklist
      view={task.checklist}
      beforeAfter={task.checklist.beforeAfter ?? []}
      path="/api/projects/{session.projectId}/tasks/{task.number}/checks"
      onchanged={onchecked}
    />
  </section>
{/if}

{#if task.plan}
  <details class="more">
    <summary class="caps">Who approves, and why</summary>
    <ApprovalPlan plan={task.plan} />
  </details>
{/if}

{#if session.technical && learned.length}
  <section>
    <h3 class="caps">What Officina learned from it</h3>
    <div class="learned">
      {#each learned as learning (learning.id)}
        <LearningCard {learning} compact />
      {/each}
    </div>
  </section>
{/if}

<details class="more">
  <summary class="caps">Details</summary>
  <TaskFacts {task} />
</details>

<style>
  section + section,
  section + .more,
  .more + .more {
    margin-top: 30px;
  }

  .more > summary {
    cursor: pointer;
    font-weight: 700;
    color: var(--text-2);
  }

  .more > summary:hover {
    color: var(--text);
  }

  .more[open] > summary {
    margin-bottom: 12px;
  }

  h3 {
    margin: 0 0 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--rule);
    font-weight: 700;
  }

  .who {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
    font-size: 13px;
  }

  .learned {
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--rule);
  }

  :global([data-look='tecnica']) h3 {
    border-bottom-width: 1.5px;
  }
</style>
