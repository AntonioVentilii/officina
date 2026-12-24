<script lang="ts">
  import { post } from '#lib/api.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { HandInDraft } from '#lib/state/task-actions.svelte.ts';

  interface Props {
    number: number;
    branch: string;
    draft: HandInDraft;
    /** Sends the hand-in as an action on the task, shown at work until the task reloads. */
    send: (request: () => Promise<string>) => Promise<boolean>;
  }

  let { number, branch, draft = $bindable(), send }: Props = $props();

  const limits = $derived(session.me?.limits.prTitle);
  const ready = $derived(limits !== undefined && draft.title.trim().length >= limits.min);

  const lines = (text: string) =>
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

  const handIn = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!session.projectId || !ready) return;
    await send(async () => {
      await post(`/api/projects/${session.projectId}/tasks/${number}/hand-in`, {
        prTitle: draft.title.trim(),
        ...(draft.body.trim() ? { prBody: draft.body.trim() } : {}),
        verified: lines(draft.checked)
      });
      return 'Handed in; the reviewers read it next';
    });
  };
</script>

{#if draft.open}
  <form class="hand-in" onsubmit={handIn}>
    <p class="faint">
      Push the task branch <code>{branch}</code> first, built by hand or with your own agents. Officina
      reads the push from GitHub and opens the pull request.
    </p>
    <label class="caps" for="hand-in-title-{number}">Pull request title</label>
    <input
      id="hand-in-title-{number}"
      class="field"
      bind:value={draft.title}
      placeholder="feat(scope): what it does"
      maxlength={limits?.max}
    />
    <label class="caps" for="hand-in-body-{number}">Pull request body (with a template)</label>
    <textarea
      id="hand-in-body-{number}"
      class="field"
      bind:value={draft.body}
      rows="6"
      maxlength={session.me?.limits.prBody}
      placeholder="Only when the project has a pull request template, and then required: write it in the template, keeping every heading"
    ></textarea>
    <label class="caps" for="hand-in-checked-{number}">What you checked (optional)</label>
    <textarea
      id="hand-in-checked-{number}"
      class="field"
      bind:value={draft.checked}
      rows="3"
      placeholder="One item per line"></textarea>
    <div class="buttons">
      <button type="button" class="btn ghost" onclick={() => (draft.open = false)}>Back</button>
      <button class="btn primary" disabled={!ready}>Hand in</button>
    </div>
  </form>
{:else}
  <button class="btn primary" onclick={() => (draft.open = true)}>Hand in the build</button>
{/if}

<style>
  .hand-in {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  p {
    margin: 0;
    font-size: 13px;
  }
</style>
