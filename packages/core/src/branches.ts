/** Every branch Officina's agents push starts with this; the contracts check it. */
export const TASK_BRANCH_PREFIX = 'officina/';

/**
 * Agents may only push to this branch; the engine rejects a push anywhere else. Help text passes a
 * placeholder such as `<n>` for the number.
 */
export const branchForTask = (taskNumber: number | string): string =>
  `${TASK_BRANCH_PREFIX}task-${taskNumber}`;

/**
 * The branch an accepted learning's edit is pushed to. A rewritten edit gets a branch of its own:
 * one an accept left before the rewrite starts from an older default branch, while retries of the
 * same edit keep reusing theirs.
 */
export const branchForLearning = (learning: {
  readonly id: string;
  readonly rewrittenAt: Date | null;
}): string =>
  `${TASK_BRANCH_PREFIX}learning-${learning.id.slice(0, 8)}` +
  (learning.rewrittenAt ? `-${learning.rewrittenAt.getTime().toString(36)}` : '');

/** An address without its trailing slash, so a path can follow it or two can be compared. */
export const withoutTrailingSlash = (url: string): string => url.replace(/\/$/, '');

/** A repository's address on GitHub, where its pages are and where it is cloned from. */
export const repoUrl = (repo: string): string => `https://github.com/${repo}`;

/** Where GitHub shows a pull request. */
export const pullRequestUrl = (repo: string, pullRequest: number): string =>
  `${repoUrl(repo)}/pull/${pullRequest}`;

/** Where GitHub shows a commit. */
export const commitUrl = (repo: string, sha: string): string => `${repoUrl(repo)}/commit/${sha}`;

/** Where the board opens a task. Task numbers are per project, so the link names the project. */
export const taskUrl = (publicUrl: string, projectId: string, taskNumber: number): string =>
  `${withoutTrailingSlash(publicUrl)}/tasks/${taskNumber}?project=${projectId}`;
