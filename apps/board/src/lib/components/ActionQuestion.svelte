<script lang="ts">
  import { CircleHelp } from '@lucide/svelte';
  import { look } from '#lib/state/look.svelte.ts';
  import type { TaskActions } from '#lib/state/task-actions.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import Markdown from './Markdown.svelte';
  import QuestionHand from './QuestionHand.svelte';
  import QuestionOptions from './QuestionOptions.svelte';
  import Working from './Working.svelte';

  interface Props {
    task: TaskDetail;
    blocked: NonNullable<TaskDetail['blocked']>;
    actions: TaskActions;
    /** Reloads the task once the question is handed on. */
    onchanged: () => Promise<boolean>;
  }

  let { task, blocked, actions, onchanged }: Props = $props();

  /** A paused task asks nothing of anyone until it is resumed. */
  const yourTurn = $derived(task.waitingOn.me && !task.paused && !actions.busy);

  const closeMerged = (event: SubmitEvent) => {
    event.preventDefault();
    const value = actions.written.close_merged.trim();
    if (value) void actions.act({ type: 'close_merged', reason: value }, 'Task closed as done');
  };

  const answer = (event: SubmitEvent) => {
    event.preventDefault();
    const value = actions.written.answer.trim();
    if (value)
      void actions.act({ type: 'answer', text: value }, 'Answer sent; the step runs again');
  };

  // What is written in the answer box goes along as a note on the chosen option, and the version
  // pins the question on screen, so an option never answers a question asked since.
  const choose = (option: string) =>
    void actions.act(
      { type: 'answer', option, text: actions.written.answer.trim(), version: blocked.version },
      'Answer sent; the step runs again'
    );
</script>

<!-- A maintainer may send a request on over a question only its requester answers. -->
{#snippet submitAsIs()}
  {#if actions.can('submit')}
    <button
      type="button"
      class="btn ghost"
      disabled={actions.busy}
      onclick={() => actions.submitAsIs()}>Submit as is</button
    >
  {/if}
{/snippet}

<section class="action-panel next blocked" class:mine={yourTurn}>
  <div class="head">
    {#if yourTurn && look.current === 'tecnica'}<strong class="you-word">Question</strong
      >{:else}<CircleHelp size={18} />{/if}
    <div>
      <div class="kicker caps">
        {task.paused ? 'Paused. ' : ''}{task.mergedEarly
          ? 'Merged on GitHub before verification'
          : blocked.needs.length
            ? `Agents cannot go on: for ${blocked.askedOf}`
            : `A question for ${blocked.askedOf}`}
      </div>
      {#if blocked.needs.length}
        <p class="needs">Needs {blocked.needs.join(', ')}.</p>
      {/if}
      <!-- Who may not close it reads only the early merge, never a question meant for another. -->
      <div class="question">
        <Markdown
          source={task.mergedEarly && !actions.can('close_merged')
            ? task.mergedEarly.text
            : blocked.question}
        />
      </div>
    </div>
  </div>
  {#if blocked.options.length}
    <QuestionOptions
      options={blocked.options}
      onchoose={actions.can('answer') ? choose : undefined}
      busy={actions.busy}
    />
  {/if}
  {#if actions.work && actions.mode !== 'cancel'}<Working work={actions.work} />{/if}
  {#if actions.can('close_merged')}
    <form onsubmit={closeMerged} class:away={actions.busy}>
      <textarea
        class="field"
        bind:value={actions.written.close_merged}
        rows="3"
        placeholder="Why is it done without verification? It is kept in the task's history."
      ></textarea>
      <div class="buttons">
        <button class="btn primary" disabled={actions.busy || !actions.written.close_merged.trim()}
          >Close as done</button
        >
      </div>
    </form>
  {/if}
  {#if actions.can('answer')}
    <form onsubmit={answer} class:away={actions.busy}>
      <textarea
        class="field"
        bind:value={actions.written.answer}
        rows="3"
        placeholder={blocked.options.length
          ? 'Your own answer, or a note to send with the option you choose'
          : 'Your answer'}></textarea>
      <div class="buttons">
        {@render submitAsIs()}
        <button class="btn primary" disabled={actions.busy || !actions.written.answer.trim()}
          >Answer</button
        >
      </div>
    </form>
  {:else if actions.can('submit')}
    <div class="buttons" class:away={actions.busy}>{@render submitAsIs()}</div>
  {/if}
  {#if actions.can('hand_question')}<QuestionHand {task} {onchanged} busy={actions.busy} />{/if}
</section>

<style>
  .blocked .head {
    align-items: flex-start;
  }

  .question :global(.md) {
    font-size: 14px;
  }

  .needs {
    margin: 4px 0 6px;
    font-size: 13.5px;
    font-weight: 700;
  }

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

  /* The forms step aside while at work, so what was written in them stays. */
  .away {
    display: none;
  }
</style>
