import { ENGINE, errorText, parseProjectConfig, type Actor } from '@officina/core';
import { appendTaskEvent, hasTaskEvent, loadTaskContext } from '@officina/db';
import { COPILOT_REVIEWERS } from '@officina/github';
import type { Pool } from 'pg';
import { eachTaskOnItsOwn, type TaskFailure } from './each-task';
import type { OnBehalf } from './on-behalf';

/**
 * Asks Copilot to review a pull request Officina opened, as the member who requested the task:
 * the App has no Copilot seat, so a branch rule asking for Copilot's review does not start it on the
 * App's pull requests. Tried once per pull request: a review Copilot already left there (asked by
 * an earlier attempt whose record was lost) is recorded instead of asking again, and one still
 * pending answers `already_pending`. Nothing here blocks the task: without the
 * member's linked account, or when GitHub refuses (no seat, no quota), the failure is recorded and
 * the task goes on.
 */
export const askCopilotToReview = async (
  pool: Pool,
  onBehalf: OnBehalf | undefined,
  input: { taskId: string; requesterId: string; repo: string; pullRequest: number }
) => {
  const ofThisPullRequest = { pullRequest: input.pullRequest };
  for (const type of ['github_copilot_review_requested', 'github_copilot_review_failed']) {
    if (await hasTaskEvent(pool, input.taskId, type, ofThisPullRequest)) return;
  }
  const requester: Actor = { kind: 'member', memberId: input.requesterId };
  const failed = (actor: Actor, login: string | null, error: string) =>
    appendTaskEvent(pool, {
      taskId: input.taskId,
      actor,
      type: 'github_copilot_review_failed',
      payload: { pullRequest: input.pullRequest, login, error }
    });
  let account: { token: string; login: string } | null = null;
  try {
    account = onBehalf ? await onBehalf.tokenFor(input.requesterId) : null;
  } catch (error) {
    await failed(ENGINE, null, errorText(error));
    return;
  }
  if (!onBehalf || !account) {
    await failed(
      ENGINE,
      null,
      onBehalf
        ? 'the requester has not connected GitHub, or their GitHub authorization expired'
        : 'connecting GitHub accounts is not set up on this server'
    );
    return;
  }
  const { token } = account;
  try {
    const reviewed = (await onBehalf.asUser.reviews(token, input.repo, input.pullRequest)).some(
      (review) => COPILOT_REVIEWERS.has(review.login)
    );
    const outcome = reviewed
      ? 'already_reviewed'
      : await onBehalf.asUser.requestCopilotReview(token, input.repo, input.pullRequest);
    await appendTaskEvent(pool, {
      taskId: input.taskId,
      actor: requester,
      type: 'github_copilot_review_requested',
      payload: { pullRequest: input.pullRequest, login: account.login, outcome }
    });
  } catch (error) {
    await failed(requester, account.login, errorText(error));
  }
};

/**
 * Asks Copilot to review the linked pull request of each task whose project sets
 * `pull_request.copilot_review`, when no attempt is recorded for it yet. Run on every scheduler
 * pass rather than right after the pull request is opened, so one opened just before a crash is
 * still asked for.
 */
export const requestCopilotReviews = async (
  pool: Pool,
  taskIds: readonly string[],
  onBehalf?: OnBehalf
): Promise<TaskFailure[]> =>
  eachTaskOnItsOwn(taskIds, async (taskId) => {
    const context = await loadTaskContext(pool, taskId);
    if (!context?.pullRequest) return;
    const config = parseProjectConfig(context.rawConfig);
    if (!config.ok || !config.config.pullRequest.copilotReview) return;
    await askCopilotToReview(pool, onBehalf, {
      taskId,
      requesterId: context.task.requesterId,
      repo: context.repo,
      pullRequest: context.pullRequest
    });
  });
