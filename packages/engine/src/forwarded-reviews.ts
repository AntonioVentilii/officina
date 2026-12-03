import { ENGINE } from '@officina/core';
import {
  appendTaskEvent,
  forwardedReviewIds,
  hasEventSinceMerging,
  latestReviewReply,
  unansweredGitHubReviews,
  type UnansweredGitHubReview
} from '@officina/db';
import type { GitHubClient, RepoRef } from '@officina/github';
import type { Pool } from 'pg';

type ForwardedReviewsPort = Pick<
  GitHubClient,
  'commentOnIssue' | 'replyToReviewThreads' | 'resolveReviewThreads'
>;

interface PullRequestAt {
  readonly taskId: string;
  readonly ref: RepoRef;
  readonly pullRequest: number;
  /** The verified head the answer describes. */
  readonly headSha: string | null;
}

/** The answer as posted: whom it answers, the commit it describes, then the builder's words. */
const reviewAnswerBody = (
  reviews: readonly Pick<UnansweredGitHubReview, 'by'>[],
  headSha: string | null,
  reply: string
): string => {
  const reviewers = [...new Set(reviews.map((review) => `\`${review.by}\``))];
  const commit = headSha === null ? '' : `, about commit \`${headSha.slice(0, 7)}\``;
  return `Answer to the review by ${reviewers.join(', ')}${commit}.\n\n${reply}`;
};

/**
 * Posts the builder's latest answer to the GitHub reviews sent back since the last answer, now that
 * the fixes are verified: in each open thread those reviews started, and on the conversation for a
 * review that left nothing on the code or whose threads are all closed. The answer of a build the
 * agent reviewers sent back is never posted, since the next round answers those reviews again.
 */
const answerForwardedReviews = async (
  pool: Pool,
  github: ForwardedReviewsPort,
  input: PullRequestAt
) => {
  const reviews = await unansweredGitHubReviews(pool, input.taskId);
  if (reviews.length === 0) return;
  const reply = await latestReviewReply(pool, input.taskId);
  // A review that left comments on the code is answered in its threads; any other on the conversation.
  const inline = reviews.flatMap((review) =>
    review.reviewId === null || review.overviewOnly ? [] : [review.reviewId]
  );
  const at = { ...input.ref, pullRequest: input.pullRequest };
  let threads = 0;
  let commented = false;
  if (reply !== null) {
    const body = reviewAnswerBody(reviews, input.headSha, reply);
    threads = inline.length
      ? await github.replyToReviewThreads({ ...at, reviewIds: inline, body })
      : 0;
    commented = threads === 0 || inline.length < reviews.length;
    if (commented)
      await github.commentOnIssue({ ...input.ref, issueNumber: input.pullRequest, body });
  }
  await appendTaskEvent(pool, {
    taskId: input.taskId,
    actor: ENGINE,
    type: 'github_reviews_answered',
    payload: { reviewIds: inline, headSha: input.headSha, threads, commented }
  });
};

/**
 * Resolves the pull request threads of the GitHub reviews that were sent back to the builder, once
 * per time the task reaches merging: by then the fixes were reviewed again and verified.
 */
const resolveForwardedThreads = async (
  pool: Pool,
  github: ForwardedReviewsPort,
  input: PullRequestAt
) => {
  if (await hasEventSinceMerging(pool, input.taskId, ['github_threads_resolved'])) return;
  const reviewIds = await forwardedReviewIds(pool, input.taskId);
  if (reviewIds.length === 0) return;
  const resolved = await github.resolveReviewThreads({
    ...input.ref,
    pullRequest: input.pullRequest,
    reviewIds
  });
  await appendTaskEvent(pool, {
    taskId: input.taskId,
    actor: ENGINE,
    type: 'github_threads_resolved',
    payload: { reviewIds, resolved }
  });
};

/**
 * Closes the GitHub reviews sent back to the builder once the task reaches merging: answers them,
 * then resolves their threads. A failed answer is retried on the next pass; the threads are
 * resolved anyway, since branch rules usually require it to merge, and the answer then goes on the
 * conversation.
 */
export const closeForwardedReviews = async (
  pool: Pool,
  github: ForwardedReviewsPort,
  input: PullRequestAt
) => {
  await answerForwardedReviews(pool, github, input).catch(() => undefined);
  await resolveForwardedThreads(pool, github, input).catch(() => undefined);
};
