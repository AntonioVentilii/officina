import type { Pool, PoolClient } from 'pg';
import { sinceHandoff } from './github';
import { HAD_A_BUILD_SINCE, SINCE_LAST_BUILD } from './runs';

/**
 * Which reviews a verified result deals with: those recorded before the task last reached merging,
 * with a build round since. Both their answer and their threads go by it.
 */
const DEALT_WITH_AT_MERGING = `id < ${sinceHandoff('$1')} and ${HAD_A_BUILD_SINCE}`;

/** A GitHub review sent back to the builder whose answer is not posted on the pull request yet. */
export interface UnansweredGitHubReview {
  /** The `review_recorded` event, which marks how far an answer reached (`github_reviews_answered`). */
  readonly eventId: number;
  readonly by: string;
  readonly notes: string;
  /** The review it came from, whose threads the answer goes in; `null` for a bot's comment. */
  readonly reviewId: number | null;
  /** It left nothing on the code, so its answer goes on the pull request's conversation. */
  readonly overviewOnly: boolean;
  /** An earlier round answered it, but the build was sent back before the answer was posted. */
  readonly carried: boolean;
}

/**
 * The forwarded reviews after the last one an answer covered: each `github_reviews_answered` names
 * the last review event it answered (`upTo`), never its own id, so a review recorded while an
 * answer was being posted stays unanswered.
 */
const unansweredReviews = async (
  pool: Pool | PoolClient,
  taskId: string,
  /** A further SQL condition on the review event's `id`. */
  within: string
): Promise<UnansweredGitHubReview[]> =>
  (
    await pool.query<UnansweredGitHubReview>(
      `select id as "eventId", payload->>'by' as by, payload->>'notes' as notes,
              (payload->>'githubReviewId')::bigint as "reviewId",
              coalesce((payload->>'overviewOnly')::boolean, false) as "overviewOnly",
              not (${SINCE_LAST_BUILD}) as carried
       from task_events
       where task_id = $1
         and id > coalesce((select max((payload->>'upTo')::bigint) from task_events
           where task_id = $1 and type = 'github_reviews_answered'), 0)
         and ${within}
         and type = 'review_recorded' and payload->>'reviewer' = 'github'
       order by id`,
      [taskId]
    )
  ).rows.map((row) => ({
    ...row,
    eventId: Number(row.eventId),
    reviewId: row.reviewId === null ? null : Number(row.reviewId)
  }));

/**
 * The GitHub reviews sent back to the builder whose answer is not posted yet, oldest first. The
 * answer is posted only once the fixes are verified, so a build the agent reviewers send back
 * answers them again in the next round.
 */
export const unansweredGitHubReviews = (pool: Pool | PoolClient, taskId: string) =>
  unansweredReviews(pool, taskId, 'true');

/**
 * The unanswered reviews the verified result answers: those recorded before the task last reached
 * merging, once a build round dealt with them. One recorded since sent the work back, so its own
 * round answers it.
 */
export const reviewsAnsweredAtMerging = (pool: Pool | PoolClient, taskId: string) =>
  unansweredReviews(pool, taskId, DEALT_WITH_AT_MERGING);

/**
 * The answer the builder agent wrote to the GitHub reviews it addressed (`reviewReply`) in the
 * round that left the task's head, `null` when it wrote none or the head came from someone else (a
 * developer's hand-in, a push from outside), whose round wrote no answer.
 */
export const latestReviewReply = async (pool: Pool | PoolClient, taskId: string) =>
  (
    await pool.query<{ reply: string | null }>(
      `select case when (select actor->>'role' from task_events
                         where task_id = $1 and type in ('pushed', 'build_unchanged')
                         order by id desc limit 1) = 'builder'
         then (select result->>'reviewReply' from runs
               where task_id = $1 and agent_role = 'builder' and status = 'succeeded'
                 and result->>'outcome' in ('pushed', 'unchanged')
               order by created_at desc limit 1)
       end as reply`,
      [taskId]
    )
  ).rows[0]?.reply ?? null;

/** The GitHub reviews sent back to the task's builder, those whose event meets `condition`. */
const reviewIdsWhere = async (
  db: Pool | PoolClient,
  taskId: string,
  condition: string
): Promise<number[]> =>
  (
    await db.query<{ review_id: string }>(
      `select distinct payload->>'githubReviewId' as review_id from task_events
       where task_id = $1 and type = 'review_recorded' and payload->>'reviewer' = 'github'
         and payload ? 'githubReviewId' and ${condition}`,
      [taskId]
    )
  ).rows.map((row) => Number(row.review_id));

/** The GitHub reviews that were ever sent back to the task's builder. */
export const forwardedReviewIds = (db: Pool | PoolClient, taskId: string): Promise<number[]> =>
  reviewIdsWhere(db, taskId, 'true');

/**
 * Those of them whose fix is verified: recorded before the task last reached merging, with a build
 * round since. One recorded after that has just sent the work back, and one that a push from
 * outside or a maintainer's approval overtook never reached a builder: nobody has looked at either.
 */
export const settledReviewIds = (db: Pool | PoolClient, taskId: string): Promise<number[]> =>
  reviewIdsWhere(db, taskId, DEALT_WITH_AT_MERGING);
