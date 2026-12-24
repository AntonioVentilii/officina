import { createSign } from 'node:crypto';
import { GitHubError, githubRequestPage } from './http';

const base64url = (input: string | Buffer): string => Buffer.from(input).toString('base64url');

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

interface CachedToken {
  readonly token: string;
  readonly expiresAtMs: number;
}

const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * Calls to GitHub as the App: the token each one is made with, and the rate limit they all share.
 * Every group of calls of the client is built over it.
 */
export const createAppAuth = (options: GitHubClientOptions) => {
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

  /** A token that authenticates as the App itself, not as one of its installations. */
  const appToken = (): string =>
    createAppJwt(options.appId, options.privateKeyPem, Math.floor(now() / 1000));

  /** A new installation token for one repository, never cached. */
  const createToken = async (
    { installationId, repo }: RepoRef,
    permissions?: TokenPermissions
  ): Promise<{ token: string; expires_at: string }> => {
    const repoName = repo.split('/')[1];
    return request<{ token: string; expires_at: string }>(
      `/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        token: appToken(),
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

  const graphql = async <T>(ref: RepoRef, query: string, variables: Record<string, unknown>) => {
    const token = await installationToken(ref);
    return request<{ data?: T; errors?: { message: string }[] }>('/graphql', {
      method: 'POST',
      token,
      body: { query, variables }
    });
  };

  return {
    now,
    request,
    requestPage,
    rateLimitedUntil,
    appToken,
    installationToken,
    runToken,
    revokeToken,
    graphql
  };
};

export type AppAuth = ReturnType<typeof createAppAuth>;
