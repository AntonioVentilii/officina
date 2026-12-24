import {
  branchForTask,
  ENGINE,
  parseProjectConfig,
  type ProjectConfig,
  type Task
} from '@officina/core';
import {
  autoVerified,
  expectedHead,
  handedToGitHub,
  hasTaskEvent,
  loadTaskContext,
  type StoredTaskContext
} from '@officina/db';
import type { GitHubClient, RepoRef } from '@officina/github';
import type { Pool } from 'pg';
import { eachTaskOnItsOwn, type TaskFailure } from './each-task';
import { closeForwardedReviews } from './forwarded-reviews';
import { freeOfHold, hasPendingBotComments } from './github-feedback';
import { autoMergeOnGitHub, awaitMerge, holdMerge } from './merge-handoff';
import { approveOnGitHub, verifierAccount, type OnBehalf } from './on-behalf';
import { implementedStatus, syncSpecStatus } from './spec-status';

export type SyncGitHubPort = Pick<
  GitHubClient,
  | 'readFile'
  | 'updateFile'
  | 'pushFacts'
  | 'commitChanges'
  | 'commentOnIssue'
  | 'editComment'
  | 'mergeWhenReady'
  | 'cancelAutoMerge'
  | 'pullRequest'
  | 'resolveReviewThreads'
  | 'replyToReviewThreads'
>;

/** A task in merging whose pull request Officina can act on. */
interface MergingTask {
  readonly context: StoredTaskContext;
  readonly config: ProjectConfig;
  readonly ref: RepoRef;
  readonly pullRequest: number;
}

const mergingTask = async (pool: Pool, taskId: string): Promise<MergingTask | null> => {
  const context = await loadTaskContext(pool, taskId);
  if (
    !context ||
    context.task.stage !== 'merging' ||
    !context.pullRequest ||
    !context.installationId
  )
    return null;
  const config = parseProjectConfig(context.rawConfig);
  if (!config.ok) return null;
  return {
    context,
    config: config.config,
    ref: { installationId: context.installationId, repo: context.repo },
    pullRequest: context.pullRequest
  };
};

/** Marks the spec Implemented on the task branch, and answers the reviews the work was sent back for. */
const writeVerified = async (
  pool: Pool,
  github: SyncGitHubPort,
  { context, config, ref, pullRequest }: MergingTask
) => {
  const taskId = context.task.id;
  await syncSpecStatus(pool, github, {
    taskId,
    ref,
    branch: branchForTask(context.number),
    base: context.defaultBranch,
    specDir: config.docs.specDir,
    status: implementedStatus(pullRequest)
  });
  await closeForwardedReviews(pool, github, {
    taskId,
    ref,
    pullRequest,
    headSha: context.task.headSha
  });
};

/**
 * The head of the open pull request when it is the verified one, else `null`. Checked on every
 * pass, not once: a push after the verification (by anyone, at any time while the task waits to
 * merge) holds the pull request and gets auto-merge turned off, since GitHub's auto-merge would
 * land whatever the branch holds once its checks pass.
 */
const verifiedHead = async (
  pool: Pool,
  github: SyncGitHubPort,
  { context, ref, pullRequest }: MergingTask
): Promise<string | null> => {
  const taskId = context.task.id;
  const expected = await expectedHead(pool, taskId);
  // Read again: the status commit moved the head, and the pull request may have closed since.
  const pr = await github.pullRequest({ ...ref, pullRequest });
  if (pr.state !== 'open') return null;
  const head = pr.head.sha;
  if (expected && head === expected) return head;
  await holdMerge(pool, { taskId, pullRequest, head });
  return null;
};

/**
 * GitHub merges on its own only when the project allows it and the chooser chose it for this
 * result; anything else is merged by a person.
 */
const mergesOnItsOwn = (config: ProjectConfig, task: Task): boolean =>
  config.pullRequest.autoMerge && task.approvalPlans.verifying?.merge === 'auto';

/** What handing a verified result over needs, whoever it is handed over as. */
interface VerifiedResult extends MergingTask {
  /** The verified head on GitHub, the status commit included. */
  readonly head: string;
  readonly taskHead: string | null;
  readonly autoMerge: boolean;
}

/**
 * Hands over a result that skipped people's verification: it has no verifier to approve as, so the
 * App turns auto-merge on. `false` when nothing should follow (`autoMergeOnGitHub`).
 */
const handOffAutoVerified = async (
  pool: Pool,
  github: SyncGitHubPort,
  { context, ref, pullRequest, head, taskHead, autoMerge }: VerifiedResult
): Promise<boolean> =>
  !autoMerge ||
  autoMergeOnGitHub(pool, {
    context,
    taskHead,
    actor: ENGINE,
    merge: () => github.mergeWhenReady({ ...ref, pullRequest, expectedHead: head })
  });

/**
 * Approves as the verifier, then turns auto-merge on as them. `false` when nothing should follow
 * (`autoMergeOnGitHub`).
 */
const handOffVerified = async (
  pool: Pool,
  onBehalf: OnBehalf,
  { context, pullRequest, head, taskHead, autoMerge }: VerifiedResult
): Promise<boolean> => {
  const taskId = context.task.id;
  await approveOnGitHub(pool, onBehalf, {
    taskId,
    projectId: context.projectId,
    taskNumber: context.number,
    repo: context.repo,
    pullRequest
  });
  // Only on top of the verifier's own approval, so it never stands in for a missing review.
  const approved = await hasTaskEvent(pool, taskId, 'github_approved', { headSha: head });
  const account = autoMerge && approved ? await verifierAccount(pool, onBehalf, taskId) : null;
  if (!account) return true;
  return autoMergeOnGitHub(pool, {
    context,
    taskHead,
    actor: account.actor,
    merge: () => onBehalf.asUser.mergeWhenReady(account.token, context.repo, pullRequest, head)
  });
};

const handOff = async (
  pool: Pool,
  github: SyncGitHubPort,
  result: VerifiedResult,
  onBehalf: OnBehalf | undefined
): Promise<boolean> => {
  if (await autoVerified(pool, result.context.task.id)) {
    return handOffAutoVerified(pool, github, result);
  }
  return onBehalf ? handOffVerified(pool, onBehalf, result) : true;
};

/** The task as it stands now, while it is still in merging at the head `seen` and nobody holds it. */
const stillToHandOver = async (pool: Pool, seen: Task): Promise<Task | null> => {
  const current = await loadTaskContext(pool, seen.id);
  if (!freeOfHold(current) || current.task.stage !== 'merging') return null;
  return current.task.headSha === seen.headSha ? current.task : null;
};

/**
 * Marks the spec Implemented once the result is verified, by people or, in a green lane that opts
 * in, automatically: the final commit before merge, as the spec workflow asks. Then approves as the
 * verifier and hands the merge to GitHub or to a person (`autoMergeOnGitHub`, `awaitMerge`). A task
 * blocked or paused waits for all of it until the hold ends.
 */
const finishVerifiedSpec = async (
  pool: Pool,
  github: SyncGitHubPort,
  taskId: string,
  onBehalf?: OnBehalf
) => {
  const merging = await mergingTask(pool, taskId);
  if (!merging) return;
  const { context, config, ref, pullRequest } = merging;
  // Merged or closed already, its webhook missed or not here yet: nothing is written to its branch
  // or threads, and the scheduler's catch-up applies what the webhook would have.
  const opened = await github.pullRequest({ ...ref, pullRequest });
  if (opened.state !== 'open') return;
  if (!freeOfHold(context)) {
    // Nothing is written or handed over until the hold ends, but auto-merge may be on already, so a
    // head nobody verified still has to turn it off.
    await verifiedHead(pool, github, merging);
    return;
  }
  await writeVerified(pool, github, merging);
  // A review may have sent the task back, or a person paused it, while the GitHub calls above ran;
  // acting on the context loaded before them would approve a head that is no longer accepted.
  const current = await stillToHandOver(pool, context.task);
  if (!current) return;
  // After the status commit, so the approval covers the final head.
  const head = await verifiedHead(pool, github, merging);
  if (!head) return;
  // A review bot's comment still settling may send the work back: nothing is handed to GitHub yet.
  if (await hasPendingBotComments(pool, context)) return;
  const taskHead = current.headSha;
  const autoMerge = mergesOnItsOwn(config, current);
  // A bot's comment arrived after the check above, or the task moved or was held: neither handed to
  // GitHub nor to a person.
  if (!(await handOff(pool, github, { ...merging, head, taskHead, autoMerge }, onBehalf))) return;
  // Sent back while it was approved: neither handed to GitHub nor to a person (both checked under
  // the task's row lock).
  if (!(await handedToGitHub(pool, taskId)))
    await awaitMerge(pool, { taskId, taskHead, pullRequest });
};

/** Finishes each task on its own: one that fails is reported and the others still go ahead. */
export const finishVerifiedSpecs = async (
  pool: Pool,
  github: SyncGitHubPort,
  taskIds: readonly string[],
  onBehalf?: OnBehalf
): Promise<TaskFailure[]> =>
  eachTaskOnItsOwn(taskIds, (taskId) => finishVerifiedSpec(pool, github, taskId, onBehalf));
