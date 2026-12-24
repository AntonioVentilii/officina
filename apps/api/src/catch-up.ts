import { errorText, branchForLearning, editsProject, WITH_PULL_REQUEST } from '@officina/core';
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

/** What a catch-up could not do for one item, named as the log names it. */
type NamedFailure<Name> = Name & { readonly error: string };

/** Runs `work` on each item on its own, so one that throws is returned and the others still run. */
const eachOnItsOwn = async <Item, Name extends object>(
  items: readonly Item[],
  nameOf: (item: Item) => Name,
  work: (item: Item) => Promise<unknown>
): Promise<NamedFailure<Name>[]> => {
  const failures: NamedFailure<Name>[] = [];
  for (const item of items) {
    try {
      await work(item);
    } catch (error) {
      failures.push({ ...nameOf(item), error: errorText(error) });
    }
  }
  return failures;
};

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
): Promise<NamedFailure<{ pullRequest: number }>[]> =>
  eachOnItsOwn(
    await listLearningPullRequests(pool, projectId),
    ({ pullRequest }) => ({ pullRequest }),
    async (learning) => {
      const pr = await github.pullRequest(learning);
      if (pr.merged) await markLearningsApplied(pool, learning.repo, learning.pullRequest);
      else if (pr.state === 'closed')
        await markLearningPullRequestsClosed(pool, learning.repo, learning.pullRequest);
    }
  );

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
): Promise<NamedFailure<{ learningId: string }>[]> =>
  eachOnItsOwn(
    await listAcceptsToCheck(pool, projectId),
    ({ id }) => ({ learningId: id }),
    (learning) => catchUpLeftAccept(pool, github, learning)
  );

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

/**
 * Asks GitHub to redeliver every delivery of the App's webhook that no attempt answered with a 2xx
 * (a deploy restart, a handler error), so it lands through the webhook route like any delivery and
 * its claim keeps it to once. The first sweep reads back as far as GitHub redelivers, each later one
 * from the previous sweep's start less a settle margin. A delivery is asked for again only once
 * the attempt the last request made has failed too, and at most `MAX_REDELIVERIES` times per
 * process; a request GitHub refused is not repeated. So a handler that failed on a passing error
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
    since = Math.min(
      start - DELIVERY_SETTLE_MS,
      ...waiting.map((delivery) => delivery.deliveredAt)
    );
    const requested: { guid: string; event: string }[] = [];
    const failures: { guid: string; event: string; error: string }[] = [];
    for (const { id, guid, event } of toAsk) {
      const count = (times.get(guid) ?? 0) + 1;
      times.set(guid, count);
      asked.set(guid, id);
      if (count >= MAX_REDELIVERIES) stopped.add(guid);
      try {
        await github.redeliverWebhook(id);
        requested.push({ guid, event });
      } catch (error) {
        stopped.add(guid);
        failures.push({ guid, event, error: errorText(error) });
      }
    }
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
