import { shortSha, errorText, type Actor } from '@officina/core';
import {
  appendTaskEvent,
  expectedHead,
  githubLoginOf,
  hasEventSinceMerging,
  latestVerifier
} from '@officina/db';
import type { GitHubAsUser } from '@officina/github';
import type { Pool } from 'pg';
import { taskLink } from './task-link';

/** Acting on GitHub as a member (the verifier, the requester), with their own linked account. */
export interface OnBehalf {
  readonly publicUrl: string;
  /** The member's token, login and GitHub's stable user id, which survives a renamed login. */
  tokenFor(memberId: string): Promise<{ token: string; login: string; userId: number } | null>;
  readonly asUser: Pick<
    GitHubAsUser,
    'pullRequest' | 'reviews' | 'approve' | 'mergeWhenReady' | 'requestCopilotReview'
  >;
}

/** A member as the actor of what is done with their own account, `null` without a usable token. */
const accountOf = async (onBehalf: OnBehalf, memberId: string) => {
  const linked = await onBehalf.tokenFor(memberId);
  const actor: Actor = { kind: 'member', memberId };
  return linked ? { actor, ...linked } : null;
};

/** The member whose approval passed the verification, with a usable token of their own. */
export const verifierAccount = async (pool: Pool, onBehalf: OnBehalf, taskId: string) => {
  const verifier = await latestVerifier(pool, taskId);
  return verifier ? accountOf(onBehalf, verifier) : null;
};

/**
 * The verifier's account to approve as. The verifier is read outside the failure path, so only a
 * token refresh GitHub refuses is recorded (once, so it is not retried every pass) and gives none.
 */
const approvingAccount = async (pool: Pool, onBehalf: OnBehalf, taskId: string) => {
  const verifier = await latestVerifier(pool, taskId);
  if (!verifier) return null;
  try {
    return await accountOf(onBehalf, verifier);
  } catch (error) {
    await appendTaskEvent(pool, {
      taskId,
      actor: { kind: 'member', memberId: verifier },
      type: 'github_approval_failed',
      payload: {
        login: (await githubLoginOf(pool, verifier)) ?? 'unknown',
        error: errorText(error)
      }
    });
    return null;
  }
};

/**
 * Approves exactly the verified head as the member, unless their approval of it is already on
 * GitHub: an approval whose record was lost (the process died, or the write failed, right after
 * GitHub took it) must not be sent twice.
 */
const approveOnce = async (
  onBehalf: OnBehalf,
  account: { token: string; login: string; userId: number },
  input: { repo: string; pullRequest: number; headSha: string; body: string }
) => {
  const reviews = await onBehalf.asUser.reviews(account.token, input.repo, input.pullRequest);
  // The member's latest review of this head is what stands: an approval later followed by a
  // request for changes is not one. Comments change nothing, so they are left out.
  const latest = reviews
    .filter(
      (review) =>
        review.userId === account.userId &&
        review.commitId === input.headSha &&
        review.state !== 'COMMENTED'
    )
    .at(-1);
  if (latest?.state === 'APPROVED') return;
  await onBehalf.asUser.approve(account.token, input.repo, input.pullRequest, {
    commitId: input.headSha,
    body: input.body
  });
};

/**
 * Once a task is verified and its spec marked Implemented, approves the pull request on GitHub as
 * the member whose approval passed the gate, so their check counts as a review there. Without that
 * member's linked account nothing happens. It is tried once; a failure is recorded. The approval is
 * recorded outside the failure path: a record that fails is tried again on the next pass, which
 * finds the approval already on GitHub and records it without approving again.
 */
export const approveOnGitHub = async (
  pool: Pool,
  onBehalf: OnBehalf,
  input: {
    taskId: string;
    projectId: string;
    taskNumber: number;
    repo: string;
    pullRequest: number;
  }
) => {
  // Once per time the task reaches merging: a fix round after a GitHub review needs a new approval.
  if (await hasEventSinceMerging(pool, input.taskId, ['github_approved', 'github_approval_failed']))
    return;
  const account = await approvingAccount(pool, onBehalf, input.taskId);
  if (!account) return;
  const { actor } = account;
  let approvedHead: string;
  try {
    const pr = await onBehalf.asUser.pullRequest(account.token, input.repo, input.pullRequest);
    if (pr.merged || pr.state !== 'open') return;
    const expected = await expectedHead(pool, input.taskId);
    // Someone pushed after the verification: approving now would put the member's name on a
    // commit they never checked.
    if (pr.head.sha !== expected) {
      await appendTaskEvent(pool, {
        taskId: input.taskId,
        actor,
        type: 'github_approval_failed',
        payload: {
          login: account.login,
          error: `the pull request head ${shortSha(pr.head.sha)} is not the verified ${expected ? shortSha(expected) : 'head'}`,
          expectedHead: expected,
          actualHead: pr.head.sha
        }
      });
      return;
    }
    await approveOnce(onBehalf, account, {
      repo: input.repo,
      pullRequest: input.pullRequest,
      headSha: expected,
      body: `Verified in ${taskLink(onBehalf.publicUrl, input.projectId, input.taskNumber)}.`
    });
    approvedHead = expected;
  } catch (error) {
    await appendTaskEvent(pool, {
      taskId: input.taskId,
      actor,
      type: 'github_approval_failed',
      payload: { login: account.login, error: errorText(error) }
    });
    return;
  }
  await appendTaskEvent(pool, {
    taskId: input.taskId,
    actor,
    type: 'github_approved',
    payload: { login: account.login, headSha: approvedHead }
  });
};
