import {
  ENGINE,
  GITHUB_REVIEWABLE,
  parseProjectConfig,
  type DecisionError,
  type GitHubFeedbackSource,
  type Stage
} from '@officina/core';
import {
  answeredOverviewLast,
  applyCommandIn,
  expectedHead,
  forwardedReviewIds,
  heldGitHubReviews,
  holdGitHubReview,
  inTransaction,
  loadTask,
  loadTaskContext,
  markBotCommentsHandled,
  markHeldReviewHandled,
  unhandledBotComments,
  type BotComment,
  type StoredTaskContext,
  type UnansweredGitHubReview
} from '@officina/db';
import type { GitHubClient, RepoRef } from '@officina/github';
import type { Pool, PoolClient } from 'pg';
import { stopAutoMergeOnLeaving } from './auto-merge';
import { eachTaskOnItsOwn, type TaskFailure } from './each-task';

/**
 * How long a review bot's comment must stay unchanged before it reaches the builder. Bots such as
 * a Claude review action post a placeholder and edit it as they work; forwarding the first text
 * would hand the builder the placeholder.
 */
export const COMMENT_SETTLE_SECONDS = 180;

export type ReviewNotes = { readonly notes: string; readonly overviewOnly: boolean };

/** The refusals that mean the task is held: a review refused this way is kept, not lost. */
const HELD: ReadonlySet<string> = new Set<DecisionError>(['blocked', 'paused']);

/** The bots a project lists as its own reviewers (`pull_request.review_bots`). */
export const reviewBotsIn = (context: StoredTaskContext | null): ReadonlySet<string> => {
  const config = context ? parseProjectConfig(context.rawConfig) : null;
  return new Set(config?.ok ? config.config.pullRequest.reviewBots : []);
};

/**
 * Keeps a forwarded review inside the approved spec: a point the spec does not cover is answered
 * as a follow-up, never built and then reverted by the spec reviewer.
 */
export const REVIEW_SCOPE_RULE =
  "Build only the points within the approved spec: a point that needs a change outside it is not built, even when it is right; say in `reviewReply` that it is out of the spec's scope and will be a follow-up. `reviewReply` describes only what the pushed code does.";

/**
 * Notes for the builder about a GitHub review an earlier round answered, whose answer was not
 * posted because the agent reviewers sent that build back: it is answered again for the new code.
 */
export const carriedReviewNotes = (review: Pick<UnansweredGitHubReview, 'by' | 'notes'>): string =>
  [
    `A review by @${review.by} on the pull request that an earlier round answered. That answer was not posted, since the build was sent back: answer it again in \`reviewReply\` for the code as this round leaves it. ${REVIEW_SCOPE_RULE}`,
    review.notes.trim()
  ].join('\n\n');

/** Notes for the builder about feedback that left nothing on the code: a verdict, an overview. */
export const overviewNotes = (what: string, by: string, body: string): string =>
  [
    `${what} by @${by} on the pull request, with no comment on the code. Check each point of it against the code and the approved spec: change what is right and within the spec, and say in \`reviewReply\` what you checked and why the rest needs no change. Finish \`unchanged\` when nothing does, including when every point is out of scope. ${REVIEW_SCOPE_RULE}`,
    body.trim()
  ].join('\n\n');

/** Feedback left on a task's pull request, for its builder. */
interface Feedback {
  readonly taskId: string;
  readonly ref: RepoRef;
  readonly pullRequest: number;
  readonly by: string;
  readonly headSha: string;
  readonly source: GitHubFeedbackSource;
  readonly review: ReviewNotes;
}

type Forwarded = { ok: true } | { ok: false; error: string };

/**
 * Sends a task back with feedback left on GitHub (`sendBack`), once per answer: an overview by a
 * bot whose last overview the builder already answered is not sent back again, so a bot that
 * reviews every push cannot loop the task.
 */
export const forwardFeedback = async (
  pool: Pool,
  github: Pick<GitHubClient, 'cancelAutoMerge'> | undefined,
  input: Feedback
): Promise<Forwarded> =>
  input.review.overviewOnly && (await answeredOverviewLast(pool, input.taskId, input.by))
    ? { ok: false, error: 'overview_already_answered' }
    : sendBack(pool, github, input);

/** The stages before a push is handed in, the first one again when a build is given back. */
const BEFORE_HAND_IN: ReadonlySet<Stage> = new Set(['ready', 'building']);

/**
 * Whether feedback was refused only because the task is still to be handed in. It may be about the push
 * about to be, or about the commit the task holds, which stays when the builder changes nothing: only
 * the hand-in tells, and then the head check drops what no longer applies.
 */
const waitsForHandIn = async (
  db: Pool | PoolClient,
  taskId: string,
  refused: string
): Promise<boolean> => {
  if (refused !== 'wrong_stage') return false;
  const task = (await loadTask(db, taskId))?.task;
  return !!task && BEFORE_HAND_IN.has(task.stage);
};

/**
 * Sends a task back to its builder with feedback left on GitHub. Auto-merge goes off if the task
 * leaves merging. A review refused because the task is blocked or paused, or still to be handed in
 * (`waitsForHandIn`), is kept for `forwardHeldReviews`, in the same transaction as the refusal. Auto-merge is left as it is while such a review waits: holding it for
 * a task held at merging is a follow-up of its own. A review already sent back is refused: GitHub's
 * delivery of it is taken again when the process that handled it stopped before saying so, and
 * neither the stage nor the head need have moved since.
 */
const sendBack = async (
  pool: Pool,
  github: Pick<GitHubClient, 'cancelAutoMerge'> | undefined,
  input: Feedback
): Promise<Forwarded> => {
  const { taskId, review, source } = input;
  const result = await inTransaction(pool, async (client) => {
    const applied = await applyCommandIn(client, {
      taskId,
      command: {
        type: 'github_review',
        headSha: input.headSha,
        by: input.by,
        source,
        notes: review.notes,
        overviewOnly: review.overviewOnly
      },
      actor: ENGINE,
      guard: async (_task, locked) =>
        !('reviewId' in source) ||
        !(await forwardedReviewIds(locked, taskId)).includes(source.reviewId)
    });
    if (
      !applied.ok &&
      'reviewId' in source &&
      (HELD.has(applied.error) || (await waitsForHandIn(client, taskId, applied.error)))
    )
      await holdGitHubReview(client, taskId, {
        reviewId: source.reviewId,
        pullRequest: input.pullRequest,
        headSha: input.headSha,
        by: input.by,
        notes: review.notes,
        overviewOnly: review.overviewOnly
      });
    return applied;
  });
  if (github) await stopAutoMergeOnLeaving(pool, github, input, result);
  return result.ok ? { ok: true } : { ok: false, error: result.error };
};

/** A task whose pull request holds a head that a review bot's comment can still send back. */
const takesComments = (
  context: StoredTaskContext | null
): context is StoredTaskContext & { pullRequest: number; installationId: number } =>
  context !== null &&
  context.pullRequest !== null &&
  context.installationId !== null &&
  GITHUB_REVIEWABLE.has(context.task.stage) &&
  !context.task.blocked &&
  !context.task.paused;

/** The comments of bots the project lists, with something to read. */
const fromListedBots = (context: StoredTaskContext, comments: readonly BotComment[]) => {
  const bots = reviewBotsIn(context);
  return comments.filter((comment) => bots.has(comment.by) && comment.body.trim() !== '');
};

/**
 * Whether a review bot the project lists has a comment on the task's pull request that was not
 * dealt with yet, settled or not: until it is, the result must not be handed to GitHub to merge.
 * Under the task's row lock it takes that transaction's client, so it never waits for a second
 * connection while others wait on the lock.
 */
export const hasPendingBotComments = async (
  db: Pool | PoolClient,
  context: StoredTaskContext
): Promise<boolean> =>
  fromListedBots(context, await unhandledBotComments(db, context.task.id, 0)).length > 0;

/**
 * The settled comments to forward: a bot whose last overview the builder already answered is left
 * out, checked bot by bot, so a bot that comments on every answer cannot loop the task.
 */
const toForward = async (pool: Pool, taskId: string, comments: readonly BotComment[]) => {
  const answered = new Set<string>();
  for (const bot of new Set(comments.map((comment) => comment.by)))
    if (await answeredOverviewLast(pool, taskId, bot)) answered.add(bot);
  await markBotCommentsHandled(
    pool,
    taskId,
    comments.filter((comment) => answered.has(comment.by)).map((comment) => comment.commentId)
  );
  return comments.filter((comment) => !answered.has(comment.by));
};

/**
 * Hands the builder, on every scheduler pass, the review bots' comments that stopped changing
 * (`COMMENT_SETTLE_SECONDS`), as one round about the head the task holds, naming every bot so the
 * loop guard knows each. A bot the project no longer lists is left out.
 */
const forwardSettledCommentsOf = async (
  pool: Pool,
  github: Pick<GitHubClient, 'cancelAutoMerge'>,
  taskId: string
) => {
  const context = await loadTaskContext(pool, taskId);
  const headSha = context?.task.headSha;
  if (!takesComments(context) || !headSha) return;
  const settled = fromListedBots(
    context,
    await unhandledBotComments(pool, taskId, COMMENT_SETTLE_SECONDS)
  );
  const comments = await toForward(pool, taskId, settled);
  const last = comments.at(-1);
  if (!last) return;
  const forwarded = await sendBack(pool, github, {
    taskId,
    ref: { installationId: context.installationId, repo: context.repo },
    pullRequest: context.pullRequest,
    by: [...new Set(comments.map((comment) => comment.by))].join(', '),
    headSha,
    source: { commentId: last.commentId },
    review: {
      notes: comments
        .map((comment) => overviewNotes('Comment', comment.by, comment.body))
        .join('\n\n'),
      overviewOnly: true
    }
  });
  if (forwarded.ok)
    await markBotCommentsHandled(
      pool,
      taskId,
      comments.map((comment) => comment.commentId)
    );
};

/** Each task on its own; the failures are returned for the log and tried again on the next pass. */
export const forwardSettledComments = async (
  pool: Pool,
  github: Pick<GitHubClient, 'cancelAutoMerge'>,
  taskIds: readonly string[]
): Promise<TaskFailure[]> =>
  eachTaskOnItsOwn(taskIds, (taskId) => forwardSettledCommentsOf(pool, github, taskId));

type HeldReviewPort = Pick<GitHubClient, 'cancelAutoMerge' | 'pullRequest'>;

/** A task on a repository Officina is installed on, neither blocked nor paused. */
const freeOfHold = (
  context: StoredTaskContext | null
): context is StoredTaskContext & { installationId: number } =>
  context !== null &&
  context.installationId !== null &&
  !context.task.blocked &&
  !context.task.paused;

/**
 * Whether the task's pull request is still open at the head Officina expects of it.
 * `adoptOutsidePushes` skips a held task and may fail on a pass, so a push made during the hold may
 * not be taken in yet; a review accepted against the old head would send the task to building,
 * where pushes from outside are no longer taken in. Auto-merge is left on while a task is held at
 * merging and the `merged` command is refused while it is held, so the pull request may also have
 * merged or closed meanwhile; the catch-up deals with that first. The task's current pull request
 * is the one read, so a review of one it no longer links is left to the lifecycle's head check, as
 * is one outside the review window.
 */
const openAtExpectedHead = async (
  pool: Pool,
  github: HeldReviewPort,
  context: StoredTaskContext & { installationId: number }
): Promise<boolean> => {
  if (!GITHUB_REVIEWABLE.has(context.task.stage) || context.pullRequest === null) return true;
  const expected = await expectedHead(pool, context.task.id);
  if (!expected) return true;
  const { installationId, repo } = context;
  const pullRequest = await github.pullRequest({
    installationId,
    repo,
    pullRequest: context.pullRequest
  });
  return pullRequest.state === 'open' && pullRequest.head.sha === expected;
};

/**
 * Sends on the reviews kept while the task was held or built, oldest first, once it is neither
 * blocked nor paused, its build is in, and its pull request is open at the head Officina expects,
 * as if each had just arrived: the same overview guard, window, head check and auto-merge stop. A
 * head that moved waits for a later pass to take it in, which drops the reviews of the old one, and
 * a pull request that merged or closed waits for the catch-up to settle the task. Each is then
 * recorded as dealt with, sent or no longer applying, and never sent again; one that finds the task
 * held again, or sent to building by the one before it, waits with the rest.
 */
const forwardHeldReviewsOf = async (pool: Pool, github: HeldReviewPort, taskId: string) => {
  const context = await loadTaskContext(pool, taskId);
  if (!freeOfHold(context) || BEFORE_HAND_IN.has(context.task.stage)) return;
  const { installationId, repo } = context;
  const reviews = await heldGitHubReviews(pool, taskId);
  if (reviews.length === 0 || !(await openAtExpectedHead(pool, github, context))) return;
  for (const held of reviews) {
    const forwarded = await forwardFeedback(pool, github, {
      taskId,
      ref: { installationId, repo },
      pullRequest: held.pullRequest,
      by: held.by,
      headSha: held.headSha,
      source: { reviewId: held.reviewId },
      review: { notes: held.notes, overviewOnly: held.overviewOnly }
    });
    if (
      !forwarded.ok &&
      (HELD.has(forwarded.error) || (await waitsForHandIn(pool, taskId, forwarded.error)))
    )
      return;
    await markHeldReviewHandled(pool, taskId, {
      reviewId: held.reviewId,
      by: held.by,
      outcome: forwarded.ok ? 'forwarded' : forwarded.error
    });
  }
};

/** Each task on its own; the failures are returned for the log and tried again on the next pass. */
export const forwardHeldReviews = async (
  pool: Pool,
  github: HeldReviewPort,
  taskIds: readonly string[]
): Promise<TaskFailure[]> =>
  eachTaskOnItsOwn(taskIds, (taskId) => forwardHeldReviewsOf(pool, github, taskId));
