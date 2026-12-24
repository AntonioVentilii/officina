const API = 'https://api.github.com';

/** How long one call may take, body included; a hung call would otherwise hold the scheduler's pass. */
export const REQUEST_TIMEOUT_MS = 30_000;

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    message: string,
    /** When a rate limit that refused this call lets calls through again (epoch ms), if it was one. */
    readonly resetAt: number | null = null
  ) {
    super(`GitHub ${status} on ${path}: ${message}`);
  }
}

/**
 * A call whose answer never arrived whole: the connection was refused, not resolved, or dropped, so
 * GitHub may have done what it asked.
 */
export class GitHubUnreachableError extends Error {
  constructor(path: string, cause: Error) {
    super(`GitHub could not be reached on ${path}: ${cause.message}`, { cause });
  }
}

/** The statuses GitHub refuses a call with when a rate limit is spent; 403 is also a missing right. */
const RATE_LIMIT_STATUSES: ReadonlySet<number> = new Set([403, 429]);

/** A header that holds a whole number of seconds, or `null` when it is missing or not one. */
const secondsIn = (headers: Headers, name: string): number | null => {
  const value = headers.get(name)?.trim();
  if (!value || !/^\d+$/.test(value)) return null;
  return Number(value);
};

/**
 * When a rate limit that refused a call lets calls through again (epoch ms), read from GitHub's
 * answer: `retry-after` (seconds from now) for a secondary limit, or `x-ratelimit-reset` (epoch
 * seconds) once `x-ratelimit-remaining` is 0 for the primary one. `null` for any other answer, a
 * 403 for a missing right included.
 */
export const rateLimitResetAt = (status: number, headers: Headers, now: number): number | null => {
  if (!RATE_LIMIT_STATUSES.has(status)) return null;
  const retryAfter = secondsIn(headers, 'retry-after');
  if (retryAfter !== null) return now + retryAfter * 1000;
  if (headers.get('x-ratelimit-remaining')?.trim() !== '0') return null;
  const reset = secondsIn(headers, 'x-ratelimit-reset');
  return reset === null ? null : reset * 1000;
};

/** The path and query of a `Link` header's `rel="next"` URL, without GitHub's origin; `null` when there is none. */
const nextPath = (link: string | null): string | null => {
  const url = link
    ?.split(',')
    .map((part) => /^\s*<([^>]+)>\s*;\s*rel="next"\s*$/.exec(part)?.[1])
    .find((found) => found !== undefined);
  if (!url) return null;
  const { pathname, search } = new URL(url);
  return pathname + search;
};

/**
 * A JSON body with the numbers of the named keys kept as their exact digits, as strings: some
 * GitHub ids (a webhook delivery's) pass 2^53, and a JavaScript number rounds them to another id.
 */
const parseBody = (text: string, exactDigits: ReadonlySet<string> | undefined): unknown =>
  exactDigits
    ? JSON.parse(text, (key, value: unknown, context?: { source?: string }) =>
        exactDigits.has(key) && typeof value === 'number'
          ? (context?.source ?? String(value))
          : value
      )
    : JSON.parse(text);

/**
 * One call to GitHub's REST or GraphQL API with a token, as the App or as a person, with the path of
 * the next page when the answer is paged by its `Link` header. An answer that is not 2xx is a
 * `GitHubError` with the start of its body, and when a rate limit refused it, the time the limit
 * resets; an empty body reads as `{}`. A call that takes longer than `REQUEST_TIMEOUT_MS` is aborted
 * and rejects with a `TimeoutError`, and one that finds no connection with a `GitHubUnreachableError`. `init.now` is the caller's clock, which a `retry-after` counts
 * from; `init.exactDigits` names the keys whose numbers are read as their exact digits.
 */
export const githubRequestPage = async <T>(
  http: typeof fetch,
  token: string,
  path: string,
  init: {
    readonly method?: string | undefined;
    readonly body?: unknown;
    readonly now?: () => number;
    readonly exactDigits?: ReadonlySet<string> | undefined;
  } = {}
): Promise<{ body: T; next: string | null }> => {
  const notAnswered = (error: Error): never => {
    throw error.name === 'TimeoutError' ? error : new GitHubUnreachableError(path, error);
  };
  const response = await http(`${API}${path}`, {
    method: init.method ?? 'GET',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' })
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
  }).catch(notAnswered);
  const text = await response.text().catch(notAnswered);
  if (!response.ok)
    throw new GitHubError(
      response.status,
      path,
      text.slice(0, 300),
      rateLimitResetAt(response.status, response.headers, (init.now ?? Date.now)())
    );
  return {
    body: (text ? parseBody(text, init.exactDigits) : {}) as T,
    next: nextPath(response.headers.get('link'))
  };
};

/** One call to GitHub, as `githubRequestPage`, read for its body only. */
export const githubRequest = async <T>(
  http: typeof fetch,
  token: string,
  path: string,
  init: Parameters<typeof githubRequestPage>[3] = {}
): Promise<T> => (await githubRequestPage<T>(http, token, path, init)).body;
