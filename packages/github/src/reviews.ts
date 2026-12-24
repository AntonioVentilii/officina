import type { AppAuth, RepoRef } from './app-auth';
import { GitHubError } from './http';

interface ReviewThread {
  readonly id: string;
  readonly isResolved: boolean;
  readonly comments: { nodes: { pullRequestReview: { fullDatabaseId: string } | null }[] };
  /** The thread's last comment, so a reply already posted is not posted again. */
  readonly latest: { nodes: { body: string }[] };
}

interface ReviewThreadsPage {
  repository: {
    pullRequest: {
      reviewThreads: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: ReviewThread[];
      };
    };
  };
}

/**
 * The review a thread's first comment is from, `undefined` when GitHub names none. GraphQL writes
 * the id as text, since it can outgrow the plain `databaseId` GitHub is removing.
 */
const reviewOf = (thread: ReviewThread): number | undefined => {
  const review = thread.comments.nodes[0]?.pullRequestReview;
  return review ? Number(review.fullDatabaseId) : undefined;
};

/** A review's inline comments, and its threads answered and resolved. */
export const createReviewCalls = ({ request, installationToken, graphql }: AppAuth) => {
  /** Inline comments of one review, as `path:line` and text, so the builder can find each one. */
  const reviewComments = async (
    ref: RepoRef & { readonly pullRequest: number; readonly reviewId: number }
  ): Promise<{ path: string; line: number | null; body: string }[]> => {
    const token = await installationToken(ref, { pull_requests: 'read' });
    const comments: {
      path: string;
      line: number | null;
      original_line: number | null;
      body: string;
    }[] = [];
    // Every page: a fix round that misses some of the comments would only be sent back again.
    for (let page = 1; ; page++) {
      const batch = await request<typeof comments>(
        `/repos/${ref.repo}/pulls/${ref.pullRequest}/reviews/${ref.reviewId}/comments?per_page=100&page=${page}`,
        { token }
      );
      comments.push(...batch);
      if (batch.length < 100) break;
    }
    return comments.map((comment) => ({
      path: comment.path,
      line: comment.line ?? comment.original_line,
      body: comment.body
    }));
  };

  /** Every review thread of a pull request, page by page, with the review its first comment is from. */
  const listReviewThreads = async (ref: RepoRef & { readonly pullRequest: number }) => {
    const [owner, name] = ref.repo.split('/');
    const threads: ReviewThread[] = [];
    let after: string | null = null;
    do {
      const response: { data?: ReviewThreadsPage; errors?: { message: string }[] } =
        await graphql<ReviewThreadsPage>(
          ref,
          'query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id isResolved comments(first: 1) { nodes { pullRequestReview { fullDatabaseId } } } latest: comments(last: 1) { nodes { body } } } } } } }',
          { owner, name, number: ref.pullRequest, after }
        );
      if (response.errors?.length) {
        throw new GitHubError(422, '/graphql reviewThreads', response.errors[0]!.message);
      }
      const page: ReviewThreadsPage['repository']['pullRequest']['reviewThreads'] | undefined =
        response.data?.repository.pullRequest.reviewThreads;
      threads.push(...(page?.nodes ?? []));
      after = page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (after);
    return threads;
  };

  /** The open threads of a pull request started by the given reviews. */
  const openThreadsOf = async (
    ref: RepoRef & { readonly pullRequest: number; readonly reviewIds: readonly number[] }
  ) =>
    (await listReviewThreads(ref)).filter((thread) => {
      const reviewId = reviewOf(thread);
      return !thread.isResolved && reviewId !== undefined && ref.reviewIds.includes(reviewId);
    });

  /** Runs a mutation on each thread, failing on the first error GitHub reports. */
  const onEachThread = async (
    ref: RepoRef,
    threads: readonly ReviewThread[],
    mutation: {
      readonly name: string;
      readonly query: string;
      readonly variables?: Record<string, unknown>;
    }
  ) => {
    for (const thread of threads) {
      const response = await graphql(ref, mutation.query, { id: thread.id, ...mutation.variables });
      if (response.errors?.length) {
        throw new GitHubError(422, `/graphql ${mutation.name}`, response.errors[0]!.message);
      }
    }
    return threads.length;
  };

  /**
   * Resolves the open threads started by the given reviews. Officina calls it once the fixes for
   * those reviews were reviewed again and verified, since the repository only merges with every
   * thread resolved.
   */
  const resolveReviewThreads = async (
    ref: RepoRef & { readonly pullRequest: number; readonly reviewIds: readonly number[] }
  ): Promise<number> =>
    onEachThread(ref, await openThreadsOf(ref), {
      name: 'resolveReviewThread',
      query:
        'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { clientMutationId } }'
    });

  /**
   * Answers in each open thread started by the given reviews, skipping a thread whose last comment
   * is this answer already, so a retry posts it once. The reviews whose threads hold it after the
   * call: a review with no open thread is not among them.
   */
  const replyToReviewThreads = async (
    ref: RepoRef & {
      readonly pullRequest: number;
      readonly reviewIds: readonly number[];
      readonly body: string;
    }
  ): Promise<number[]> => {
    const open = await openThreadsOf(ref);
    const unanswered = open.filter((thread) => thread.latest.nodes[0]?.body !== ref.body);
    await onEachThread(ref, unanswered, {
      name: 'addPullRequestReviewThreadReply',
      query:
        'mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { id } } }',
      variables: { body: ref.body }
    });
    const answered = new Set(open.map(reviewOf));
    return ref.reviewIds.filter((id) => answered.has(id));
  };

  return { reviewComments, resolveReviewThreads, replyToReviewThreads };
};
