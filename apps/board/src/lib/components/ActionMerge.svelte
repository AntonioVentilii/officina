<script lang="ts">
  import { GitMerge } from '@lucide/svelte';
  import { session } from '#lib/state/session.svelte.ts';
  import type { TaskDetail } from '#lib/types.ts';

  const AUTO_MERGES = 'Auto-merge is on: GitHub merges once checks pass and threads are resolved.';

  interface Props {
    task: TaskDetail;
    /** Whether an action is at work on the task: it then waits on nobody. */
    busy: boolean;
  }

  let { task, busy }: Props = $props();

  // A review can send a merging task back, and an update can move its head: the engine then hands it
  // over anew, so what it recorded before says nothing about this time.
  const handoff = $derived(
    task.events.slice(
      task.events.findLastIndex(
        ({ type, payload }) =>
          type === 'head_carried' || (type === 'stage_changed' && payload.to === 'merging')
      ) + 1
    )
  );
  const latest = (...types: string[]) => handoff.findLast(({ type }) => types.includes(type));
  const githubApproved = $derived(
    latest('github_approved')?.payload as { login: string } | undefined
  );
  // GitHub merges at once a pull request that already meets its rules; its webhook then closes the task.
  const merged = $derived(latest('github_auto_merge')?.payload.merge === 'merged');
  const githubFailed = $derived(
    latest('github_approval_failed')?.payload as { login: string; error?: string } | undefined
  );
  // The engine's latest word on merging: waiting for a person, handed to GitHub, or held for
  // unverified commits.
  const held = $derived(
    latest('awaiting_merge', 'github_auto_merge', 'merge_held')?.type === 'merge_held'
  );
  // The engine approves as whoever passed the verification, never as whoever looks at the panel,
  // and has given up on it once it leaves the merge to a person.
  const approvesAsViewer = $derived(
    !latest('awaiting_merge') &&
      task.events.findLast(
        ({ type, payload }) =>
          type === 'approval_recorded' && payload.gate === 'verifying' && payload.satisfied
      )?.payload.memberId === session.me?.member.id
  );
  // A finished task waits only on the learning pull requests it left open.
  const openLearning = $derived(
    task.stage === 'done' ? task.learningPullRequests.filter((pr) => pr.state === 'open') : []
  );
</script>

{#if openLearning.length}
  <section class="action-panel next github" class:mine={task.waitingOn.me && !busy}>
    <div class="head">
      <GitMerge size={18} />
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
  <section class="action-panel next github">
    <div class="head">
      <GitMerge size={18} />
      <div class="grow">
        <div class="kicker caps">
          {held ? 'Do not merge yet' : task.autoVerified ? 'Low-risk change' : 'Checked'}
        </div>
        {#if held}
          <div class="label">
            The branch holds commits nobody verified. Do not merge the pull request until they are
            reviewed.
          </div>
        {:else if merged}
          <div class="label">Merged on GitHub; the task closes itself.</div>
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
            {task.autoMergeOn
              ? AUTO_MERGES
              : 'It waits for a person to merge it there; the task closes itself.'}
          </div>
        {:else if githubFailed}
          <div class="label">
            Approving on GitHub as @{githubFailed.login} failed: approve and merge there.
          </div>
          {#if githubFailed.error}
            <div class="approval faint">{githubFailed.error}</div>
          {/if}
        {:else if session.me?.github && approvesAsViewer}
          <div class="label">
            Approving on GitHub as @{session.me.github.login} once the spec is marked Implemented…
          </div>
        {:else}
          <div class="label">
            {task.autoMergeOn
              ? AUTO_MERGES
              : 'Merge the pull request on GitHub; the task closes itself.'}
          </div>
          {#if session.me?.githubAvailable && !session.me.github}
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
  </section>
{/if}
