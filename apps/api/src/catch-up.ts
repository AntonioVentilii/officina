import { branchForLearning, editsProject, WITH_PULL_REQUEST } from '@officina/core';
import {
  clearAcceptAttempt,
  listAcceptsToCheck,
  listLearningPullRequests,
  loadTaskContext,
  markLearningPullRequestsClosed,
  markLearningsApplied,
  recordLeftAccept,
  STALE_CLAIM_MS,
  type AcceptToCheck
} from '@officina/db';
import { eachTaskOnItsOwn, type TaskFailure } from '@officina/engine';
import {
  GitHubError,
  REDELIVERY_WINDOW_MS,
  deliveriesToRedeliver,
  type GitHubClient,
  type WebhookAction,
  type WebhookDelivery
} from '@officina/github';
import type { Pool } from 'pg';
import { handleWebhookAction, type ConfigReader } from './webhooks';

/** What the catch-up for a missed pull request webhook reads from GitHub. */
export type PullRequestReader = ConfigReader & Pick<GitHubClient, 'pullRequest'>;

/**
 * Applies the webhook's own handling when the pull request of a task that may have one was closed:
 * a merge, or a close without merging, which GitHub can report from the first push on.
 */
const catchUpPullRequest = async (pool: Pool, github: PullRequestReader, taskId: string) => {
  const context = await loadTaskContext(pool, taskId);
  if (!context || !WITH_PULL_REQUEST.has(context.task.stage)) return;
  // Its early merge is recorded already: GitHub has nothing more to say about it.
  if (context.task.mergedEarly) return;
  if (!context.pullRequest || !context.installationId) return;
  const prNumber = context.pullRequest;
  const pr = await github.pullRequest({
    installationId: context.installationId,
    repo: context.repo,
    pullRequest: prNumber
  });
  if (pr.state !== 'closed') return;
  const repo = context.repo;
  const action: WebhookAction = pr.merged
    ? {
        kind: 'pull_request_merged',
        repo,
        prNumber,
        by: pr.merged_by?.login ?? null,
        at: pr.merged_at
      }
    : { kind: 'pull_request_closed', repo, prNumber };
  await handleWebhookAction(pool, action, github);
};

/**
 * Catches up a pull request merged or closed whose webhook never arrived (a deploy restart, a
 * handler error): GitHub redelivers only when a person asks, and the task would wait forever for
 * a pull request that is gone. It reads the pull request of each task from building up to merging
 * and applies what the webhook would have, which is also how a merge Officina made straight away
 * (`mergeWhenReady` answering `merged`) reaches its task. A merge before the task reached merging
 * is recorded and holds the task for a person, after which its pull request is not read again.
 * Each task is tried on its own; the failures are returned for the log and tried again on the next
 * pass.
 */
export const catchUpPullRequests = async (
  pool: Pool,
  github: PullRequestReader,
  taskIds: readonly string[]
): Promise<TaskFailure[]> =>
  eachTaskOnItsOwn(taskIds, (taskId) => catchUpPullRequest(pool, github, taskId));

/**
 * Marks applied the accepted learnings of a project whose pull request merged while its webhook
 * was missed, and closed those whose pull request was closed without merging, as the webhook would
 * have (`markLearningsApplied`, `markLearningPullRequestsClosed`). Each pull request is tried on its
 * own; the failures are returned for the log and tried again on the next pass.
 */
export const catchUpLearningPullRequests = async (
  pool: Pool,
  github: Pick<GitHubClient, 'pullRequest'>,
  projectId: string
): Promise<{ pullRequest: number; error: string }[]> => {
  const failures: { pullRequest: number; error: string }[] = [];
  for (const learning of await listLearningPullRequests(pool, projectId)) {
    try {
      const pr = await github.pullRequest(learning);
      if (pr.merged) await markLearningsApplied(pool, learning.repo, learning.pullRequest);
      else if (pr.state === 'closed')
        await markLearningPullRequestsClosed(pool, learning.repo, learning.pullRequest);
    } catch (error) {
      failures.push({ pullRequest: learning.pullRequest, error: (error as Error).message });
    }
  }
  return failures;
};

/**
 * Records the pull request a marked accept left from the branch of the learning's current edit,
 * the only one holding the edit the card shows: accepted while it is open, applied once merged.
 * The mark is cleared when the branch has none, when it was closed unmerged (the edit never landed,
 * so the learning is offered again), or when it was not recorded (`recordLeftAccept`).
 */
const catchUpLeftAccept = async (
  pool: Pool,
  github: Pick<GitHubClient, 'pullRequestFrom'>,
  learning: AcceptToCheck
) => {
  const clear = () => clearAcceptAttempt(pool, learning.id, learning.attempt);
  // An agent learning opens no pull request, so there is nothing to look for.
  if (!editsProject(learning.target)) return clear();
  const pr = await github.pullRequestFrom({
    installationId: learning.installationId,
    repo: learning.repo,
    branch: branchForLearning(learning),
    base: learning.defaultBranch
  });
  if (!pr || pr.state === 'closed') return clear();
  const recorded = await recordLeftAccept(pool, {
    id: learning.id,
    attempt: learning.attempt,
    status: pr.state === 'merged' ? 'applied' : 'accepted',
    prNumber: pr.number,
    prUrl: pr.url
  });
  if (!recorded) await clear();
};

/**
 * Records the proposed learnings of a project whose accept opened the pull request but lost its
 * record (the process stopped, the write failed, GitHub's answer was lost, or the claim was taken
 * over), so the card stops offering Accept for a pull request already open or merged. Each accept
 * marks its learning; once no claim is live, the branch is read and the mark recorded or cleared,
 * so each attempt is looked at once. Each learning is tried on its own; the failures are returned
 * for the log and tried again on the next pass.
 */
export const catchUpLeftAccepts = async (
  pool: Pool,
  github: Pick<GitHubClient, 'pullRequestFrom'>,
  projectId: string
): Promise<{ learningId: string; error: string }[]> => {
  const failures: { learningId: string; error: string }[] = [];
  for (const learning of await listAcceptsToCheck(pool, projectId)) {
    try {
      await catchUpLeftAccept(pool, github, learning);
    } catch (error) {
      failures.push({ learningId: learning.id, error: (error as Error).message });
    }
  }
  return failures;
};

/**
 * Longer than GitHub waits for a delivery's answer, so a delivery still in flight during one sweep
 * is in the next one's window.
 */
const DELIVERY_SETTLE_MS = 2 * 60 * 1000;

/**
 * How many times one process asks GitHub to redeliver the same delivery: enough for a handler
 * that failed once on a passing error, few enough that one that keeps failing is not looped.
 */
const MAX_REDELIVERIES = 3;

/** Whether a spent rate limit refused the call; the same call goes through once it resets. */
const isRateLimit = (error: unknown): boolean =>
  error instanceof GitHubError && (error.resetAt !== null || error.status === 429);

/** Whether GitHub refused a request for what it asks, so asking again would be refused again. */
const refusedForGood = (error: unknown): boolean =>
  error instanceof GitHubError && !isRateLimit(error) && error.status >= 400 && error.status < 500;

/**
 * Asks GitHub to redeliver every delivery of the App's webhook that no attempt answered with a 2xx
 * (a deploy restart, a handler error), so it lands through the webhook route like any delivery and
 * its claim keeps it to once. The first sweep reads back as far as GitHub redelivers, each later one
 * from the previous sweep's start less a settle margin. A delivery is asked for again only once
 * the attempt the last request made has failed too, and at most `MAX_REDELIVERIES` times per
 * process; a request GitHub refused is not repeated, and one that failed on a limit, an outage or a
 * timeout is made again by a later sweep, whose window stays open back to it. So a handler that failed on a passing error
 * gets another try, and one that keeps failing is never looped. A delivery whose last attempt is
 * no older than a claim's life (`STALE_CLAIM_MS`) waits for a later sweep, and the window stays
 * open back to it: the process that died in a deploy may still hold its claim, so asked now it
 * would be answered `duplicate`, count as answered and never be handled. One sweep runs at a
 * time, so the scheduler can start it without waiting for it: asked again while one runs, `sweep`
 * resolves to `null` at once, and only the running one reports. A sweep returns what it asked for
 * and the requests that failed, for the log, and throws only when the listing fails, which leaves
 * the window where it was.
 */
export const createDeliveryCatchUp = (
  github: Pick<GitHubClient, 'webhookDeliveries' | 'redeliverWebhook'>,
  now: () => number
) => {
  let since = now() - REDELIVERY_WINDOW_MS;
  // The attempt each delivery was last asked for from, how many times, and those never asked again.
  const asked = new Map<string, WebhookDelivery['id']>();
  const times = new Map<string, number>();
  const stopped = new Set<string>();
  const sweepOnce = async () => {
    const start = now();
    const failed = deliveriesToRedeliver(await github.webhookDeliveries(since), asked).filter(
      (delivery) => !stopped.has(delivery.guid)
    );
    const claimable = start - STALE_CLAIM_MS;
    // Strict, as `claimDelivery` takes a claim over only once it is older than its life.
    const toAsk = failed.filter((delivery) => delivery.deliveredAt < claimable);
    const waiting = failed.filter((delivery) => delivery.deliveredAt >= claimable);
    const requested: { guid: string; event: string }[] = [];
    const failures: { guid: string; event: string; error: string }[] = [];
    for (const { id, guid, event } of toAsk) {
      try {
        await github.redeliverWebhook(id);
        const count = (times.get(guid) ?? 0) + 1;
        times.set(guid, count);
        asked.set(guid, id);
        if (count >= MAX_REDELIVERIES) stopped.add(guid);
        requested.push({ guid, event });
      } catch (error) {
        failures.push({ guid, event, error: (error as Error).message });
        if (refusedForGood(error)) stopped.add(guid);
        // The limit would refuse the rest too.
        if (isRateLimit(error)) break;
      }
    }
    const unasked = toAsk.filter(({ id, guid }) => asked.get(guid) !== id && !stopped.has(guid));
    since = Math.max(
      // GitHub redelivers nothing older.
      start - REDELIVERY_WINDOW_MS,
      Math.min(
        start - DELIVERY_SETTLE_MS,
        ...[...waiting, ...unasked].map((delivery) => delivery.deliveredAt)
      )
    );
    return { requested, failures };
  };
  let running = false;
  const sweep = async () => {
    if (running) return null;
    running = true;
    try {
      return await sweepOnce();
    } finally {
      running = false;
    }
  };
  return { sweep };
};
