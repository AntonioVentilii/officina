import {
  statusFailure,
  suiteBranch,
  suiteFailure,
  type CheckSuite,
  type CommitStatus
} from './checks';
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Checks GitHub's `X-Hub-Signature-256` header against the raw request body, in constant time. */
export const verifyWebhookSignature = (
  secret: string,
  rawBody: string,
  signatureHeader: string | null
): boolean => {
  if (!secret || !signatureHeader?.startsWith('sha256=')) return false;
  const expected = Buffer.from(
    `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`
  );
  const received = Buffer.from(signatureHeader);
  return expected.length === received.length && timingSafeEqual(expected, received);
};

export type WebhookAction =
  | {
      readonly kind: 'push';
      readonly repo: string;
      /** Branch name, without `refs/heads/`. */
      readonly branch: string;
      readonly changedPaths: readonly string[];
    }
  | {
      readonly kind: 'pull_request_merged';
      readonly repo: string;
      readonly prNumber: number;
      /** The GitHub login that merged it, and when (ISO 8601); null when GitHub did not say. */
      readonly by: string | null;
      readonly at: string | null;
    }
  /** Closed without being merged; a reopened one comes back as a new pull request. */
  | { readonly kind: 'pull_request_closed'; readonly repo: string; readonly prNumber: number }
  | {
      /** A review on a pull request that asks for changes, from a bot such as Copilot or a person. */
      readonly kind: 'pull_request_reviewed';
      readonly repo: string;
      readonly prNumber: number;
      readonly reviewId: number;
      readonly commitId: string;
      readonly by: string;
      readonly bot: boolean;
      readonly state: 'commented' | 'changes_requested';
      readonly body: string;
    }
  | {
      /** A comment on a pull request's conversation by a bot, such as a review action's summary. */
      readonly kind: 'pull_request_commented';
      readonly repo: string;
      readonly prNumber: number;
      readonly commentId: number;
      readonly by: string;
      readonly body: string;
      /** When GitHub last saw it edited, so an edit delivered late never replaces a newer one. */
      readonly updatedAt: string | null;
    }
  | {
      /** A check suite or a commit status failed on a commit. */
      readonly kind: 'checks_failed';
      readonly repo: string;
      readonly headSha: string;
      /**
       * The repository's own branch a check suite ran on, which must be the task's; `null` for a
       * commit status, which names only the commit and only someone who may write to the
       * repository can set.
       */
      readonly branch: string | null;
      /** The suite that failed; `null` for a commit status. */
      readonly suiteId: number | null;
      readonly details: string;
    };

const COMMENT_ACTIONS: ReadonlySet<string> = new Set(['created', 'edited']);
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

interface RepoPayload {
  repository?: { full_name?: string };
}

/** Reads one kind of delivery about a repository, or `null` when it asks nothing of the engine. */
type EventReader = (repo: string, payload: object) => WebhookAction | null;

const pullRequestAction: EventReader = (repo, payload) => {
  const body = payload as {
    action?: string;
    pull_request?: {
      merged?: boolean;
      number?: number;
      merged_by?: { login?: string } | null;
      merged_at?: string | null;
    };
  };
  const pull = body.pull_request;
  if (body.action !== 'closed' || !pull?.number) return null;
  if (pull.merged !== true) return { kind: 'pull_request_closed', repo, prNumber: pull.number };
  return {
    kind: 'pull_request_merged',
    repo,
    prNumber: pull.number,
    by: pull.merged_by?.login ?? null,
    at: pull.merged_at ?? null
  };
};

const pushAction: EventReader = (repo, payload) => {
  const body = payload as {
    ref?: string;
    commits?: { added?: string[]; modified?: string[]; removed?: string[] }[];
  };
  if (!body.ref?.startsWith('refs/heads/')) return null;
  const changedPaths = [
    ...new Set(
      (body.commits ?? []).flatMap((commit) => [
        ...(commit.added ?? []),
        ...(commit.modified ?? []),
        ...(commit.removed ?? [])
      ])
    )
  ];
  return { kind: 'push', repo, branch: body.ref.slice('refs/heads/'.length), changedPaths };
};

interface Author {
  login?: string;
  type?: string;
}

const isBot = (author: Author | undefined) => author?.type === 'Bot';

interface ReviewPayload {
  id?: number;
  state?: string;
  body?: string | null;
  commit_id?: string;
  author_association?: string;
  user?: Author;
}

interface IdentifiedReview extends ReviewPayload {
  id: number;
  commit_id: string;
  user: Author & { login: string };
}

const isIdentified = (review: ReviewPayload | undefined): review is IdentifiedReview =>
  Boolean(review?.id && review.commit_id && review.user?.login);

/** Approvals and dismissals ask for nothing; only a review that may want changes is acted on. */
const stateWantingChanges = (review: ReviewPayload) => {
  const state = review.state?.toLowerCase();
  return state === 'commented' || state === 'changes_requested' ? state : null;
};

/**
 * Anyone on GitHub can review a pull request on a public repository, and a review becomes the
 * builder's next brief. Only people who already hold standing on the repository may steer it
 * (the association is a first filter; write access is checked before a review is forwarded); a
 * bot can only review where an admin installed it.
 */
const maySteer = (review: ReviewPayload) =>
  isBot(review.user) || TRUSTED_ASSOCIATIONS.has(review.author_association ?? '');

const reviewAction: EventReader = (repo, payload) => {
  const { action, review, pull_request } = payload as {
    action?: string;
    review?: ReviewPayload;
    pull_request?: { number?: number };
  };
  if (action !== 'submitted' || !isIdentified(review)) return null;
  const state = stateWantingChanges(review);
  if (!state || !pull_request?.number || !maySteer(review)) return null;
  return {
    kind: 'pull_request_reviewed',
    repo,
    prNumber: pull_request.number,
    reviewId: review.id,
    commitId: review.commit_id,
    by: review.user.login,
    bot: isBot(review.user),
    state,
    body: review.body ?? ''
  };
};

interface CommentedIssue {
  number?: number;
  pull_request?: unknown;
}

interface CommentPayload {
  id?: number;
  body?: string | null;
  updated_at?: string;
  user?: Author;
}

/** The number of the pull request a comment is on, or `null` on an issue that is not one. */
const commentedPullRequest = (issue: CommentedIssue | undefined): number | null =>
  issue?.pull_request ? (issue.number ?? null) : null;

interface BotCommentPayload extends CommentPayload {
  id: number;
  user: Author & { login: string };
}

/** A person's comment may only be a question; what a person wants changed comes as a review. */
const isBotComment = (comment: CommentPayload | undefined): comment is BotCommentPayload =>
  Boolean(comment?.id && comment.user?.login) && isBot(comment?.user);

const commentAction: EventReader = (repo, payload) => {
  const { action, issue, comment } = payload as {
    action?: string;
    issue?: CommentedIssue;
    comment?: CommentPayload;
  };
  const prNumber = commentedPullRequest(issue);
  // An edit counts like a new comment: bots post a placeholder and edit it as they work.
  if (!COMMENT_ACTIONS.has(action ?? '') || !prNumber || !isBotComment(comment)) return null;
  return {
    kind: 'pull_request_commented',
    repo,
    prNumber,
    commentId: comment.id,
    by: comment.user.login,
    body: comment.body ?? '',
    updatedAt: comment.updated_at ?? null
  };
};

// Found by the commit and its branch rather than by pull request: a suite started by a push to
// the task branch lists no pull request, and a commit status never does.
const checkSuiteAction: EventReader = (repo, payload) => {
  const { action, check_suite: suite } = payload as {
    action?: string;
    check_suite?: CheckSuite & { head_sha?: string };
  };
  if (action !== 'completed' || !suite?.head_sha) return null;
  const branch = suiteBranch(suite);
  const details = suiteFailure(suite);
  return details && branch
    ? {
        kind: 'checks_failed',
        repo,
        headSha: suite.head_sha,
        branch,
        suiteId: suite.id ?? null,
        details
      }
    : null;
};

const statusAction: EventReader = (repo, payload) => {
  const status = payload as CommitStatus & { sha?: string };
  const details = status.sha ? statusFailure(status) : null;
  return details && status.sha
    ? { kind: 'checks_failed', repo, headSha: status.sha, branch: null, suiteId: null, details }
    : null;
};

/** A map, not an object: the event name comes from a request header. */
const EVENT_READERS: ReadonlyMap<string | null, EventReader> = new Map([
  ['pull_request', pullRequestAction],
  ['push', pushAction],
  ['pull_request_review', reviewAction],
  ['issue_comment', commentAction],
  ['check_suite', checkSuiteAction],
  ['status', statusAction]
]);

/**
 * Reduces a GitHub delivery to the few things the engine acts on. Everything else returns `null`
 * and is acknowledged without effect.
 */
export const parseWebhookEvent = (event: string | null, payload: unknown): WebhookAction | null => {
  if (typeof payload !== 'object' || payload === null) return null;
  const repo = (payload as RepoPayload).repository?.full_name;
  if (!repo) return null;
  return EVENT_READERS.get(event)?.(repo, payload) ?? null;
};
