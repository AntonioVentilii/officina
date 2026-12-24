import { ENGINE, errorText } from '@officina/core';
import {
  appendTaskEvent,
  hasEventSinceMerging,
  latestReviewReply,
  reviewsAnsweredAtMerging,
  settledReviewIds,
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
 * Posts the builder's latest answer to the GitHub reviews the verified result answers (those
 * recorded before the task reached merging): in each open thread those reviews started, and on the
 * conversation when a review left nothing on the code or has no open thread left. The answer of a
 * build the agent reviewers sent back is never posted, since the next round answers those reviews
 * again; a review recorded since the task reached merging is left to its own round.
 */
const answerForwardedReviews = async (
  pool: Pool,
  github: ForwardedReviewsPort,
  input: PullRequestAt
) => {
  const reviews = await reviewsAnsweredAtMerging(pool, input.taskId);
  if (reviews.length === 0) return;
  const reply = await latestReviewReply(pool, input.taskId);
  // A review that left comments on the code is answered in its threads; any other on the conversation.
  const inline = reviews.flatMap((review) =>
    review.reviewId === null || review.overviewOnly ? [] : [review.reviewId]
  );
  let inThreads: number[] = [];
  let commented = false;
  if (reply !== null) {
    const body = reviewAnswerBody(reviews, input.headSha, reply);
    if (inline.length)
      inThreads = await github.replyToReviewThreads({
        ...input.ref,
        pullRequest: input.pullRequest,
        reviewIds: inline,
        body
      });
    commented = reviews.some(
      (review) => review.reviewId === null || !inThreads.includes(review.reviewId)
    );
    if (commented)
      await github.commentOnIssue({ ...input.ref, issueNumber: input.pullRequest, body });
  }
  await appendTaskEvent(pool, {
    taskId: input.taskId,
    actor: ENGINE,
    type: 'github_reviews_answered',
    payload: {
      upTo: Math.max(...reviews.map((review) => review.eventId)),
      headSha: input.headSha,
      inThreads,
      commented
    }
  });
};

/**
 * Resolves the pull request threads of the GitHub reviews that were sent back to the builder, once
 * per time the task reaches merging: by then the fixes were reviewed again and verified. A review
 * that lands while the pass runs keeps its threads open for its own round.
 */
const resolveForwardedThreads = async (
  pool: Pool,
  github: ForwardedReviewsPort,
  input: PullRequestAt
) => {
  if (await hasEventSinceMerging(pool, input.taskId, ['github_threads_resolved'])) return;
  const reviewIds = await settledReviewIds(pool, input.taskId);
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
 * conversation. What failed, for the log: neither failure holds the merge back.
 */
export const closeForwardedReviews = async (
  pool: Pool,
  github: ForwardedReviewsPort,
  input: PullRequestAt
): Promise<string[]> => {
  const problems: string[] = [];
  await answerForwardedReviews(pool, github, input).catch((error: unknown) =>
    problems.push(`the GitHub reviews were not answered: ${errorText(error)}`)
  );
  await resolveForwardedThreads(pool, github, input).catch((error: unknown) =>
    problems.push(`the review threads were not resolved: ${errorText(error)}`)
  );
  return problems;
};
