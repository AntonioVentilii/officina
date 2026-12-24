<script lang="ts">
  import { GitMerge } from '@lucide/svelte';
  import { look } from '#lib/state/look.svelte.ts';
  import { session } from '#lib/state/session.svelte.ts';
  import type { TaskActions } from '#lib/state/task-actions.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';
  import Working from './Working.svelte';

  interface Props {
    task: TaskDetail;
    actions: TaskActions;
  }

  let { task, actions }: Props = $props();

  const lastEvent = (type: string) =>
    [...task.events].reverse().find((event) => event.type === type);
  const githubApproved = $derived(
    lastEvent('github_approved')?.payload as { login: string; merge?: string } | undefined
  );
  const githubFailed = $derived(
    lastEvent('github_approval_failed')?.payload as { login: string; error?: string } | undefined
  );
  // The engine's latest word on merging: waiting for a person, or held for unverified commits.
  const held = $derived(
    [...task.events]
      .reverse()
      .find((event) => event.type === 'awaiting_merge' || event.type === 'merge_held')?.type ===
      'merge_held'
  );
  // A finished task waits only on the learning pull requests it left open.
  const openLearning = $derived(
    task.stage === 'done' ? task.learningPullRequests.filter((pr) => pr.state === 'open') : []
  );

  const yourTurn = $derived(task.waitingOn.me && !actions.busy);
</script>

<!-- Tecnica says whose turn it is with a yellow tag, not with a yellow panel. -->
{#snippet turn()}
  {#if yourTurn && look.current === 'tecnica'}
    <strong class="you-word">Your turn</strong>
  {:else}
    <GitMerge size={18} />
  {/if}
{/snippet}

{#if openLearning.length}
  <section class="action-panel next github" class:mine={yourTurn}>
    <div class="head">
      {@render turn()}
      <div class="grow">
        <div class="kicker caps">Done; a learning is left to merge</div>
        <div class="label">{task.waitingOn.label}</div>
      </div>
      {#each openLearning as pr (pr.number)}
        <a class="btn" href={pr.url} target="_blank" rel="noopener noreferrer">
          Open #{pr.number}
        </a>
      {/each}
    </div>
  </section>
{:else}
  <section class="action-panel next github" class:mine={yourTurn}>
    <div class="head">
      {@render turn()}
      <div class="grow">
        <div class="kicker caps">
          {held ? 'Do not merge yet' : task.autoVerified ? 'Low-risk change' : 'Checked'}
        </div>
        {#if held}
          <div class="label">
            The branch holds commits nobody verified. Do not merge the pull request until they are
            reviewed.
          </div>
        {:else if task.autoVerified}
          <div class="label">
            Agents and GitHub's checks reviewed it; no person needs to check a change like this.
            {task.autoMergeOn
              ? 'GitHub merges it once its rules are met.'
              : 'It waits for a person to merge it on GitHub.'}
          </div>
        {:else if githubApproved}
          <div class="label">
            Approved on GitHub as @{githubApproved.login}.
            {githubApproved.merge === 'merged'
              ? 'Merged; the task closes itself.'
              : task.autoMergeOn
                ? 'Auto-merge is on: GitHub merges once checks pass and threads are resolved.'
                : 'It waits for a person to merge it there; the task closes itself.'}
          </div>
        {:else if githubFailed}
          <div class="label">
            Approving on GitHub as @{githubFailed.login} failed: approve and merge there.
          </div>
          {#if githubFailed.error}
            <div class="approval faint">{githubFailed.error}</div>
          {/if}
        {:else if session.me?.github}
          <div class="label">
            Approving on GitHub as @{session.me.github.login} once the spec is marked Implemented…
          </div>
        {:else}
          <div class="label">Merge the pull request on GitHub; the task closes itself.</div>
          {#if session.me?.githubAvailable}
            <div class="approval faint">
              <button
                class="link-button"
                disabled={session.changingAccount}
                onclick={() => session.connectGitHub()}>Connect GitHub</button
              >
              and your next verification approves the pull request on GitHub as you.
            </div>
          {/if}
        {/if}
      </div>
      {#if task.pullRequestUrl}
        <a
          class="btn"
          class:primary={!githubApproved}
          href={task.pullRequestUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open pull request
        </a>
      {/if}
    </div>
    {#if actions.work && actions.mode !== 'cancel'}<Working work={actions.work} />{/if}
  </section>
{/if}
