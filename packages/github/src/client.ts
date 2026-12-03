import { createSign } from 'node:crypto';
import type { PushFacts } from '@officina/core';
import {
  ACTIVITY_PAGE,
  activityPeriod,
  activitySince,
  type ActivityItem,
  type RefActivityLog
} from './activity';
import { failuresOn } from './checks';
import { COMPARE_FILE_LIMIT, changeFingerprint, type ComparedFile } from './compare';
import type { WebhookDelivery } from './deliveries';
import { GitHubError, githubRequestPage } from './http';
import { mergeWhenReadyWith } from './merge';

export { COMPARE_FILE_LIMIT } from './compare';

/** Compare statuses of a file that is new at its path on the branch. */
const ADDED_STATUSES: ReadonlySet<string> = new Set(['added', 'copied', 'renamed']);

const base64url = (input: string | Buffer): string => Buffer.from(input).toString('base64url');

/** The paths a list of changed files touches, a renamed file under both names. */
const touchedPaths = (files: readonly { filename: string; previous_filename?: string }[]) => [
  ...new Set(files.flatMap((file) => [file.filename, file.previous_filename ?? []].flat()))
];

/** A short-lived JWT that authenticates as the GitHub App itself. */
export const createAppJwt = (appId: string, privateKeyPem: string, nowSeconds: number): string => {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  // Backdated a minute to tolerate clock drift; GitHub rejects lifetimes over ten minutes.
  const payload = base64url(
    JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: appId })
  );
  const signature = createSign('RSA-SHA256')
    .update(`${header}.${payload}`)
    .sign(privateKeyPem, 'base64url');
  return `${header}.${payload}.${signature}`;
};

export interface GitHubClientOptions {
  readonly appId: string;
  readonly privateKeyPem: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

/** Repository permissions requested for an installation token, never more than the app was granted. */
export type TokenPermissions = Readonly<
  Partial<Record<'contents' | 'pull_requests' | 'issues', 'read' | 'write'>>
>;

export interface RepoRef {
  readonly installationId: number;
  /** `owner/name` */
  readonly repo: string;
}

export interface RefSnapshot {
  /** Branch name to the sha it points at. */
  readonly branches: Readonly<Record<string, string>>;
  /** Tag name to the sha it points at. */
  readonly tags: Readonly<Record<string, string>>;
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

/** One entry of the App webhook's delivery log, as GitHub sends it. */
interface RawDelivery {
  /** Read as its exact digits (`DELIVERY_ID_KEYS`): GitHub's delivery ids pass 2^53. */
  readonly id: string;
  readonly guid: string;
  readonly delivered_at: string;
  readonly status_code: number;
  readonly event: string;
}

/** The keys of a delivery log entry whose numbers are ids, read as their exact digits. */
const DELIVERY_ID_KEYS: ReadonlySet<string> = new Set(['id']);

interface CachedToken {
  readonly token: string;
  readonly expiresAtMs: number;
}

const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** The repository permissions that let a person push; GitHub reports `maintain` as `write`. */
const WRITE_PERMISSIONS: ReadonlySet<string> = new Set(['admin', 'write']);

export const createGitHubClient = (options: GitHubClientOptions) => {
  const http = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const tokens = new Map<string, CachedToken>();

  let limitedUntil = 0;

  /** Remembers when a rate limit that refused a call resets, for `rateLimitedUntil`. */
  const requestPage = async <T>(
    path: string,
    init: { method?: string; token: string; body?: unknown; exactDigits?: ReadonlySet<string> }
  ): Promise<{ body: T; next: string | null }> => {
    try {
      return await githubRequestPage<T>(http, init.token, path, { ...init, now });
    } catch (error) {
      if (error instanceof GitHubError && error.resetAt !== null)
        limitedUntil = Math.max(limitedUntil, error.resetAt);
      throw error;
    }
  };

  const request = async <T>(
    path: string,
    init: { method?: string; token: string; body?: unknown }
  ): Promise<T> => (await requestPage<T>(path, init)).body;

  /**
   * Until when a rate limit refuses the App's calls (epoch ms), as GitHub last said; `null` once
   * that time has passed. The scheduler waits for it instead of calling GitHub on every pass.
   */
  const rateLimitedUntil = (): number | null => (limitedUntil > now() ? limitedUntil : null);

  /** A new installation token for one repository, never cached. */
  const createToken = async (
    { installationId, repo }: RepoRef,
    permissions?: TokenPermissions
  ): Promise<{ token: string; expires_at: string }> => {
    const jwt = createAppJwt(options.appId, options.privateKeyPem, Math.floor(now() / 1000));
    const repoName = repo.split('/')[1];
    return request<{ token: string; expires_at: string }>(
      `/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        token: jwt,
        body: permissions ? { repositories: [repoName], permissions } : { repositories: [repoName] }
      }
    );
  };

  /**
   * Installation tokens are scoped to the one repository being worked on, not everything the
   * app is installed on, optionally narrowed to specific permissions (an agent that only reads gets
   * a token that cannot push), and reused until shortly before they expire.
   */
  const installationToken = async (
    ref: RepoRef,
    permissions?: TokenPermissions
  ): Promise<string> => {
    const key = `${ref.installationId}:${ref.repo}:${JSON.stringify(permissions ?? {})}`;
    const cached = tokens.get(key);
    if (cached && cached.expiresAtMs - REFRESH_MARGIN_MS > now()) return cached.token;
    const created = await createToken(ref, permissions);
    tokens.set(key, { token: created.token, expiresAtMs: Date.parse(created.expires_at) });
    return created.token;
  };

  /**
   * A token for one agent run alone, shared with nothing else, so revoking it when the run ends
   * leaves the agent nothing to write with.
   */
  const runToken = async (ref: RepoRef, permissions: TokenPermissions): Promise<string> =>
    (await createToken(ref, permissions)).token;

  /** Revokes an installation token at once, instead of waiting for its hour to pass. */
  const revokeToken = async (token: string): Promise<void> => {
    await request('/installation/token', { method: 'DELETE', token });
  };

  /**
   * Reads what a branch really changed relative to its base. Renamed files count under both names,
   * so moving a protected file out of its folder still touches the protected path. If GitHub may
   * have cut the file list, the diff size is reported as unbounded so size guardrails trip.
   */
  const pushFacts = async (
    ref: RepoRef & { readonly base: string; readonly branch: string }
  ): Promise<PushFacts> => {
    const token = await installationToken(ref);
    const branch = await request<{ commit: { sha: string } }>(
      `/repos/${ref.repo}/branches/${encodeURIComponent(ref.branch)}`,
      { token }
    );
    const headSha = branch.commit.sha;
    const comparison = await request<{
      files?: { filename: string; previous_filename?: string; status: string; changes: number }[];
    }>(`/repos/${ref.repo}/compare/${encodeURIComponent(ref.base)}...${headSha}`, { token });

    const files = comparison.files ?? [];
    const changedPaths = touchedPaths(files);
    const addedPaths = files
      .filter((file) => ADDED_STATUSES.has(file.status))
      .map((file) => file.filename);
    const truncated = comparison.files === undefined || files.length >= COMPARE_FILE_LIMIT;
    const diffLines = truncated
      ? Number.MAX_SAFE_INTEGER
      : files.reduce((total, file) => total + file.changes, 0);
    return { headSha, changedPaths, addedPaths, diffLines };
  };

  /** What a head changes against the base (`changeFingerprint`). */
  const changeOf = async (ref: RepoRef & { readonly base: string; readonly head: string }) => {
    const token = await installationToken(ref);
    const comparison = await request<{ files?: ComparedFile[] }>(
      `/repos/${ref.repo}/compare/${encodeURIComponent(ref.base)}...${ref.head}`,
      { token }
    );
    return changeFingerprint(comparison.files);
  };

  /** Every ref under a prefix (`heads`, `tags`), by name; every page, so none is left unread. */
  const matchingRefs = async (
    ref: RepoRef,
    token: string,
    prefix: string
  ): Promise<Record<string, string>> => {
    const refs: { ref: string; object: { sha: string } }[] = [];
    for (let page = 1; ; page++) {
      const batch = await request<typeof refs>(
        `/repos/${ref.repo}/git/matching-refs/${prefix}?per_page=100&page=${page}`,
        { token }
      );
      refs.push(...batch);
      if (batch.length < 100) break;
    }
    return Object.fromEntries(
      refs.map((each) => [each.ref.slice(`refs/${prefix}/`.length), each.object.sha])
    );
  };

  /**
   * The refs a builder's token could rewrite: every branch and every tag. Taken before and after a
   * build run, so a push anywhere but the task's own branch is caught.
   */
  const refSnapshot = async (ref: RepoRef): Promise<RefSnapshot> => {
    const token = await installationToken(ref, { contents: 'read' });
    return {
      branches: await matchingRefs(ref, token, 'heads'),
      tags: await matchingRefs(ref, token, 'tags')
    };
  };

  let appLogin: Promise<string> | null = null;

  /** The login GitHub shows for what this App does, `<app-slug>[bot]`; read once. */
  const appBotLogin = (): Promise<string> => {
    const jwt = createAppJwt(options.appId, options.privateKeyPem, Math.floor(now() / 1000));
    appLogin ??= request<{ slug: string }>('/app', { token: jwt }).then(
      (app) => `${app.slug}[bot]`,
      (error: unknown) => {
        appLogin = null;
        throw error;
      }
    );
    return appLogin;
  };

  /**
   * Who changed one branch (`refName` is `refs/heads/<name>`) at or after `since`, from the
   * repository's activity, which names the account behind each push, creation and deletion.
   */
  const refActivity = async (
    ref: RepoRef & { readonly refName: string; readonly since: Date }
  ): Promise<RefActivityLog> => {
    const token = await installationToken(ref, { contents: 'read' });
    const query = new URLSearchParams({
      ref: ref.refName,
      time_period: activityPeriod(ref.since, now()),
      per_page: String(ACTIVITY_PAGE)
    });
    const items = await request<ActivityItem[]>(`/repos/${ref.repo}/activity?${query}`, { token });
    return activitySince(items, ref.since);
  };

  /**
   * Whether `base` moving from `since` to `sha` is a pull request merged on top of it. Such a move
   * went through the branch rules, unlike a push made with a builder's token. The new head must
   * descend from the old one: an older merge commit would be a rewrite back in history.
   */
  const isPullRequestMerge = async (
    ref: RepoRef & { readonly sha: string; readonly base: string; readonly since: string }
  ): Promise<boolean> => {
    const token = await installationToken(ref, { contents: 'read', pull_requests: 'read' });
    const comparison = await request<{ status: string }>(
      `/repos/${ref.repo}/compare/${ref.since}...${ref.sha}`,
      { token }
    );
    if (comparison.status !== 'ahead') return false;
    const pulls = await request<
      { merged_at: string | null; merge_commit_sha: string | null; base: { ref: string } }[]
    >(`/repos/${ref.repo}/commits/${ref.sha}/pulls`, { token });
    return pulls.some(
      (pull) =>
        pull.merged_at !== null && pull.merge_commit_sha === ref.sha && pull.base.ref === ref.base
    );
  };

  /**
   * Whether a commit is already on a branch: the branch is that commit or descends from it. A sha
   * GitHub does not know as a commit counts as not on it.
   */
  const isOnBranch = async (
    ref: RepoRef & { readonly sha: string; readonly branch: string }
  ): Promise<boolean> => {
    const token = await installationToken(ref, { contents: 'read' });
    try {
      const comparison = await request<{ status: string }>(
        `/repos/${ref.repo}/compare/${ref.sha}...${encodeURIComponent(ref.branch)}`,
        { token }
      );
      return comparison.status === 'identical' || comparison.status === 'ahead';
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 404 || error.status === 422)) {
        return false;
      }
      throw error;
    }
  };

  /** A commit's parents and the paths it changes. */
  const commitChanges = async (
    ref: RepoRef & { readonly sha: string }
  ): Promise<{ parents: string[]; paths: string[] }> => {
    const token = await installationToken(ref, { contents: 'read' });
    const commit = await request<{
      parents: { sha: string }[];
      files?: { filename: string; previous_filename?: string }[];
    }>(`/repos/${ref.repo}/commits/${encodeURIComponent(ref.sha)}`, { token });
    return {
      parents: commit.parents.map((parent) => parent.sha),
      paths: touchedPaths(commit.files ?? [])
    };
  };

  /** The installation of this app on a repository, authenticated as the app itself. */
  const repoInstallationId = async (repo: string): Promise<number> => {
    const jwt = createAppJwt(options.appId, options.privateKeyPem, Math.floor(now() / 1000));
    const installation = await request<{ id: number }>(`/repos/${repo}/installation`, {
      token: jwt
    });
    return installation.id;
  };

  /**
   * The App webhook's deliveries made at or after `since` (epoch ms), newest first, read page by
   * page until a page reaches back past `since`.
   */
  const webhookDeliveries = async (since: number): Promise<WebhookDelivery[]> => {
    const jwt = createAppJwt(options.appId, options.privateKeyPem, Math.floor(now() / 1000));
    const deliveries: WebhookDelivery[] = [];
    let path: string | null = '/app/hook/deliveries?per_page=100';
    while (path) {
      const page: { body: RawDelivery[]; next: string | null } = await requestPage<RawDelivery[]>(
        path,
        { token: jwt, exactDigits: DELIVERY_ID_KEYS }
      );
      const read = page.body.map((raw) => ({
        id: raw.id,
        guid: raw.guid,
        deliveredAt: Date.parse(raw.delivered_at),
        statusCode: raw.status_code,
        event: raw.event
      }));
      deliveries.push(...read.filter((delivery) => delivery.deliveredAt >= since));
      path = read.some((delivery) => delivery.deliveredAt < since) ? null : page.next;
    }
    return deliveries;
  };

  /** Asks GitHub to deliver one delivery of the App's webhook again. */
  const redeliverWebhook = async (deliveryId: string): Promise<void> => {
    const jwt = createAppJwt(options.appId, options.privateKeyPem, Math.floor(now() / 1000));
    await request<unknown>(`/app/hook/deliveries/${deliveryId}/attempts`, {
      method: 'POST',
      token: jwt
    });
  };

  const defaultBranch = async (ref: RepoRef): Promise<string> => {
    const token = await installationToken(ref, { contents: 'read' });
    return (await request<{ default_branch: string }>(`/repos/${ref.repo}`, { token }))
      .default_branch;
  };

  const contentsPath = (repo: string, path: string) =>
    `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;

  /**
   * A file's text and blob sha at a branch (or a commit), or `null` when no file exists there. A directory (or a
   * symlink or submodule) at that path is not a file, so it reads as missing instead of failing.
   */
  const readFile = async (
    ref: RepoRef & { readonly path: string; readonly branch: string }
  ): Promise<{ text: string; sha: string } | null> => {
    const token = await installationToken(ref, { contents: 'read' });
    try {
      const file = await request<
        { type?: string; content: string; encoding: string; sha: string } | unknown[]
      >(`${contentsPath(ref.repo, ref.path)}?ref=${encodeURIComponent(ref.branch)}`, { token });
      if (Array.isArray(file) || file.type !== 'file') return null;
      return {
        text: Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8').toString(
          'utf8'
        ),
        sha: file.sha
      };
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
  };

  /** Commits a new version of one file to a branch; `sha` is the blob being replaced, absent for a new file. */
  const updateFile = async (
    ref: RepoRef & {
      readonly path: string;
      readonly branch: string;
      readonly text: string;
      readonly sha?: string | undefined;
      readonly message: string;
    }
  ): Promise<{ commitSha: string | null; parentSha: string | null }> => {
    const token = await installationToken(ref, { contents: 'write' });
    const written = await request<{
      commit?: { sha?: string; parents?: { sha: string }[] };
    }>(contentsPath(ref.repo, ref.path), {
      method: 'PUT',
      token,
      body: {
        message: ref.message,
        content: Buffer.from(ref.text, 'utf8').toString('base64'),
        sha: ref.sha,
        branch: ref.branch
      }
    });
    return {
      commitSha: written.commit?.sha ?? null,
      parentSha: written.commit?.parents?.[0]?.sha ?? null
    };
  };

  /** A file's text at a branch, or `null` when no file exists there. */
  const fileContent = async (
    ref: RepoRef & { readonly path: string; readonly branch: string }
  ): Promise<string | null> => (await readFile(ref))?.text ?? null;

  /**
   * Creates a branch at the current head of another one. A branch an earlier attempt left is kept as
   * it is, never moved, so a retry cannot undo what was written on it since.
   */
  const createBranch = async (
    ref: RepoRef & { readonly branch: string; readonly from: string }
  ): Promise<void> => {
    const token = await installationToken(ref, { contents: 'write' });
    const head = await request<{ object: { sha: string } }>(
      `/repos/${ref.repo}/git/ref/heads/${encodeURIComponent(ref.from)}`,
      { token }
    );
    try {
      await request(`/repos/${ref.repo}/git/refs`, {
        method: 'POST',
        token,
        body: { ref: `refs/heads/${ref.branch}`, sha: head.object.sha }
      });
    } catch (error) {
      const exists =
        error instanceof GitHubError &&
        error.status === 422 &&
        error.message.includes('Reference already exists');
      if (!exists) throw error;
    }
  };

  /** The `head` filter GitHub lists pull requests by, for one of the repository's own branches. */
  const headOf = (ref: RepoRef & { readonly branch: string }) =>
    encodeURIComponent(`${ref.repo.split('/')[0]!}:${ref.branch}`);

  /**
   * The pull requests open from one of the repository's own branches, to any base or to one. Every
   * page is read before anything acts on them, so closing some cannot shift the pages still unread.
   */
  const openFromBranch = async (
    ref: RepoRef & { readonly branch: string; readonly base?: string },
    token: string
  ) => {
    const base = ref.base === undefined ? '' : `&base=${encodeURIComponent(ref.base)}`;
    const pulls: { number: number; html_url: string }[] = [];
    for (let page = 1; ; page++) {
      const batch = await request<typeof pulls>(
        `/repos/${ref.repo}/pulls?state=open&head=${headOf(ref)}${base}&per_page=100&page=${page}`,
        { token }
      );
      pulls.push(...batch);
      if (batch.length < 100) break;
    }
    return pulls;
  };

  /** Opens a pull request, or returns the one already open from the same branch to the same base. */
  const openPullRequest = async (
    ref: RepoRef & {
      readonly base: string;
      readonly branch: string;
      readonly title: string;
      readonly body: string;
    }
  ): Promise<{ number: number; url: string }> => {
    const token = await installationToken(ref);
    try {
      const created = await request<{ number: number; html_url: string }>(
        `/repos/${ref.repo}/pulls`,
        {
          method: 'POST',
          token,
          body: { base: ref.base, head: ref.branch, title: ref.title, body: ref.body }
        }
      );
      return { number: created.number, url: created.html_url };
    } catch (error) {
      if (!(error instanceof GitHubError && error.status === 422)) throw error;
      // An earlier attempt may have opened it before failing: that one is the answer.
      const open = await openFromBranch(ref, token);
      if (!open[0]) throw error;
      return { number: open[0].number, url: open[0].html_url };
    }
  };

  /**
   * The pull request from a branch to a base: the one open, else the newest, merged or closed
   * unmerged; null when the branch never had one. GitHub lists the newest first, and a branch
   * Officina opens pull requests from has a handful at most, so the first page holds them.
   */
  const pullRequestFrom = async (
    ref: RepoRef & { readonly branch: string; readonly base: string }
  ): Promise<{ number: number; url: string; state: 'open' | 'merged' | 'closed' } | null> => {
    const pulls = await request<
      { number: number; html_url: string; state: string; merged_at: string | null }[]
    >(
      `/repos/${ref.repo}/pulls?state=all&head=${headOf(ref)}&base=${encodeURIComponent(ref.base)}` +
        '&sort=created&direction=desc&per_page=100',
      { token: await installationToken(ref) }
    );
    const pull = pulls.find((each) => each.state === 'open') ?? pulls[0];
    if (!pull) return null;
    const state = pull.state === 'open' ? 'open' : pull.merged_at === null ? 'closed' : 'merged';
    return { number: pull.number, url: pull.html_url, state };
  };

  /** Closes every pull request still open from a branch; none open is not an error. */
  const closePullRequestsFrom = async (ref: RepoRef & { readonly branch: string }) => {
    const token = await installationToken(ref);
    for (const pull of await openFromBranch(ref, token)) {
      await request(`/repos/${ref.repo}/pulls/${pull.number}`, {
        method: 'PATCH',
        token,
        body: { state: 'closed' }
      });
    }
  };

  /** Posts a comment on an issue or pull request, and answers its id, to edit it later. */
  const commentOnIssue = async (
    ref: RepoRef & { readonly issueNumber: number; readonly body: string }
  ): Promise<{ id: number }> => {
    const token = await installationToken(ref);
    const posted = await request<{ id: number }>(
      `/repos/${ref.repo}/issues/${ref.issueNumber}/comments`,
      { method: 'POST', token, body: { body: ref.body } }
    );
    return { id: posted.id };
  };

  /** Replaces the text of a comment the App posted. */
  const editComment = async (
    ref: RepoRef & { readonly commentId: number; readonly body: string }
  ): Promise<void> => {
    const token = await installationToken(ref);
    await request(`/repos/${ref.repo}/issues/comments/${ref.commentId}`, {
      method: 'PATCH',
      token,
      body: { body: ref.body }
    });
  };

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

  /**
   * Whether a person may write to the repository. A member of the owning organization or a
   * collaborator may hold no more than read or triage there, and GitHub answers 404 for someone it
   * does not know as a collaborator.
   */
  const canWrite = async (ref: RepoRef & { readonly login: string }): Promise<boolean> => {
    const token = await installationToken(ref);
    try {
      const { permission } = await request<{ permission?: string }>(
        `/repos/${ref.repo}/collaborators/${encodeURIComponent(ref.login)}/permission`,
        { token }
      );
      return WRITE_PERMISSIONS.has(permission ?? '');
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return false;
      throw error;
    }
  };

  const graphql = async <T>(ref: RepoRef, query: string, variables: Record<string, unknown>) => {
    const token = await installationToken(ref);
    const response = await request<{ data?: T; errors?: { message: string }[] }>('/graphql', {
      method: 'POST',
      token,
      body: { query, variables }
    });
    return response;
  };

  /**
   * A pull request as GitHub has it now: open or closed, merged or not (by whom and when), and its
   * head commit.
   */
  const pullRequest = (ref: RepoRef & { readonly pullRequest: number }) =>
    installationToken(ref).then((token) =>
      request<{
        node_id: string;
        state: string;
        merged: boolean;
        merged_by: { login: string } | null;
        merged_at: string | null;
        head: { sha: string };
      }>(`/repos/${ref.repo}/pulls/${ref.pullRequest}`, { token })
    );

  /** What already failed on a commit of a branch (`failuresOn`). */
  const failedChecks = async (ref: RepoRef & { readonly sha: string; readonly branch: string }) => {
    const token = await installationToken(ref);
    return failuresOn((path) => request(path, { token }), ref.repo, ref);
  };

  /**
   * Turns on auto-merge as the app, for a result that needed no person's check, so the branch
   * rules (checks, resolved threads, any required review) still decide when it lands.
   */
  const mergeWhenReady = async (
    ref: RepoRef & { readonly pullRequest: number; readonly expectedHead: string }
  ): Promise<'auto_merge' | 'merged'> =>
    mergeWhenReadyWith(
      {
        graphql: (query, variables) => graphql(ref, query, variables),
        merge: async (body) =>
          request(`/repos/${ref.repo}/pulls/${ref.pullRequest}/merge`, {
            method: 'PUT',
            token: await installationToken(ref),
            body
          })
      },
      (await pullRequest(ref)).node_id,
      ref.expectedHead
    );

  /** Turns auto-merge off, so work sent back to building cannot land before it is checked again. */
  const cancelAutoMerge = async (ref: RepoRef & { readonly pullRequest: number }) => {
    const pr = await pullRequest(ref);
    const response = await graphql(
      ref,
      'mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }',
      { id: pr.node_id }
    );
    const message = response.errors?.map((error) => error.message).join('; ') ?? '';
    // Auto-merge already off is the outcome wanted; anything else must be retried.
    if (message && !/not in auto.?merge|auto.?merge is not enabled|is not enabled/i.test(message)) {
      throw new GitHubError(422, '/graphql disablePullRequestAutoMerge', message);
    }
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

  /** The review a thread's first comment is from, `undefined` when GitHub names none. */
  const reviewOf = (thread: ReviewThread) =>
    thread.comments.nodes[0]?.pullRequestReview?.databaseId;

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

  return {
    installationToken,
    runToken,
    revokeToken,
    repoInstallationId,
    webhookDeliveries,
    redeliverWebhook,
    defaultBranch,
    fileContent,
    readFile,
    updateFile,
    createBranch,
    pushFacts,
    changeOf,
    refSnapshot,
    appBotLogin,
    refActivity,
    isPullRequestMerge,
    isOnBranch,
    commitChanges,
    openPullRequest,
    pullRequestFrom,
    closePullRequestsFrom,
    commentOnIssue,
    editComment,
    reviewComments,
    canWrite,
    mergeWhenReady,
    pullRequest,
    failedChecks,
    cancelAutoMerge,
    resolveReviewThreads,
    replyToReviewThreads,
    rateLimitedUntil
  };
};

export type GitHubClient = ReturnType<typeof createGitHubClient>;
