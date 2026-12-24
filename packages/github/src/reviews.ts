import type { AppAuth, RepoRef } from './app-auth';
import { GitHubError, everyPage } from './http';

interface PullRequestComment {
  readonly pull_request_review_id: number | null;
  readonly path: string;
  readonly line: number | null;
  readonly original_line: number | null;
  readonly body: string;
}

interface ReviewThread {
  readonly id: string;
  readonly isResolved: boolean;
  readonly comments: { nodes: { pullRequestReview: { databaseId: number } | null }[] };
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

/** The review a thread's first comment is from, `undefined` when GitHub names none. */
const reviewOf = (thread: ReviewThread) => thread.comments.nodes[0]?.pullRequestReview?.databaseId;

/** A review's inline comments, and its threads answered and resolved. */
export const createReviewCalls = ({ request, installationToken, graphql }: AppAuth) => {
  /** Inline comments of one review, as `path:line` and text, so the builder can find each one. */
  const reviewComments = async (
    ref: RepoRef & { readonly pullRequest: number; readonly reviewId: number }
  ): Promise<{ path: string; line: number | null; body: string }[]> => {
    const token = await installationToken(ref, { pull_requests: 'read' });
    // The pull request's own comments: GitHub's list of one review's comments leaves out their lines.
    // Every page: a fix round that misses some of the comments would only be sent back again.
    const comments = await everyPage((query) =>
      request<PullRequestComment[]>(
        `/repos/${ref.repo}/pulls/${ref.pullRequest}/comments?${query}`,
        { token }
      )
    );
    return comments
      .filter((comment) => comment.pull_request_review_id === ref.reviewId)
      .map((comment) => ({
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
          'query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id isResolved comments(first: 1) { nodes { pullRequestReview { databaseId } } } latest: comments(last: 1) { nodes { body } } } } } } }',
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
