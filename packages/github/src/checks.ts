import { COPILOT_REVIEW_CHECK } from './copilot';
import { everyPage, GitHubError } from './http';

/**
 * Check suite conclusions that mean the checks failed. `action_required` is not one: it waits for
 * someone to approve the run, and a suite nobody ran says nothing about the work.
 */
const FAILED_CONCLUSIONS: ReadonlySet<string> = new Set([
  'failure',
  'timed_out',
  'startup_failure'
]);

/** Commit status states that mean the status failed. */
const FAILED_STATUSES: ReadonlySet<string> = new Set(['failure', 'error']);

interface SuitePullRequest {
  readonly head?: { readonly repo?: { readonly id?: number } };
  readonly base?: { readonly repo?: { readonly id?: number } };
}

export interface CheckSuite {
  readonly id?: number;
  readonly conclusion?: string | null;
  readonly app?: { readonly name?: string };
  readonly head_branch?: string | null;
  readonly pull_requests?: readonly SuitePullRequest[];
}

/**
 * The branch of the repository itself a check suite ran for, or `null` when it ran for a fork: a
 * fork can carry the same commit and open a pull request whose checks fail, so a suite counts for a
 * task only when it ran on the task's own branch. GitHub leaves a fork's head branch empty; a pull
 * request whose head lives in another repository marks a fork too.
 */
export const suiteBranch = (suite: CheckSuite): string | null =>
  suite.head_branch &&
  (suite.pull_requests ?? []).every((pr) => pr.head?.repo?.id === pr.base?.repo?.id)
    ? suite.head_branch
    : null;

type Get = <T>(path: string) => Promise<T>;

/**
 * Whether a suite that failed still says something against the work. Its checks tell: one run again
 * may have passed since, and a Copilot review that could not run, for want of a quota for example,
 * is a workflow on the pull request's branch like any other and says nothing about the work. A
 * suite with no checks, such as one that could not start, or with one not finished yet, counts.
 */
export const suiteStillFails = async (
  get: Get,
  repo: string,
  suiteId: number | null
): Promise<boolean> => {
  if (suiteId === null) return true;
  const runs = await everyPage(async (page) => {
    const { check_runs: batch } = await get<{
      check_runs?: { readonly name: string; readonly conclusion: string | null }[];
    }>(`/repos/${repo}/check-suites/${suiteId}/check-runs?${page}`);
    return batch ?? [];
  });
  return (
    runs.length === 0 ||
    runs.some(
      ({ name, conclusion }) =>
        conclusion === null || (FAILED_CONCLUSIONS.has(conclusion) && name !== COPILOT_REVIEW_CHECK)
    )
  );
};

export interface CommitStatus {
  readonly state?: string;
  readonly context?: string;
  readonly description?: string | null;
  readonly target_url?: string | null;
}

/** What a failed check suite says for the builder, or `null` when it did not fail. */
export const suiteFailure = (suite: CheckSuite): string | null =>
  suite.conclusion && FAILED_CONCLUSIONS.has(suite.conclusion)
    ? `${suite.app?.name ?? 'checks'}: ${suite.conclusion}`
    : null;

/**
 * What a failed commit status says for the builder, with where to look, or `null` when it did not
 * fail. Commit statuses are what CI outside GitHub Actions reports with, such as a deploy preview.
 */
export const statusFailure = (status: CommitStatus): string | null => {
  if (!status.state || !FAILED_STATUSES.has(status.state)) return null;
  return [
    `${status.context ?? 'status'}: ${status.state}`,
    status.description ? `(${status.description})` : null,
    status.target_url ?? null
  ]
    .filter(Boolean)
    .join(' ');
};

/**
 * What already failed on a commit, its check suites that ran on `branch` and its latest commit
 * statuses, as the webhooks would have reported them: for a head Officina takes in after GitHub
 * sent those webhooks. Suites that no longer say anything against the work are left out
 * (`suiteStillFails`). A repository where the App may not read commit statuses (the permission is
 * not granted yet) has none to report, and its check suites still count.
 */
export const failuresOn = async (
  get: Get,
  repo: string,
  ref: { readonly sha: string; readonly branch: string }
): Promise<string[]> => {
  const { sha, branch } = ref;
  const commit = `/repos/${repo}/commits/${sha}`;
  const suites = await everyPage(
    async (query) =>
      (await get<{ check_suites?: CheckSuite[] }>(`${commit}/check-suites?${query}`))
        .check_suites ?? []
  );
  const statuses = await everyPage(
    async (query) =>
      (await get<{ statuses?: CommitStatus[] }>(`${commit}/status?${query}`)).statuses ?? []
  ).catch((error: unknown) => {
    const forbidden =
      error instanceof GitHubError &&
      // A spent rate limit answers 403 too, and says nothing about the statuses.
      error.resetAt === null &&
      (error.status === 403 || error.status === 404);
    if (forbidden) return [];
    throw error;
  });
  const failures: string[] = [];
  for (const suite of suites) {
    const failure = suiteBranch(suite) === branch ? suiteFailure(suite) : null;
    if (failure && (await suiteStillFails(get, repo, suite.id ?? null))) failures.push(failure);
  }
  return [...failures, ...statuses.map(statusFailure)].filter(
    (failure): failure is string => failure !== null
  );
};
