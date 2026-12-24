import type { PushFacts } from '@officina/core';
import {
  expectedHead,
  hasTaskEvent,
  recordSpecStatus,
  recordSpecStatusIn,
  whileTaskAt
} from '@officina/db';
import { GitHubError, type GitHubClient, type RepoRef } from '@officina/github';
import type { Pool } from 'pg';

/**
 * A task's spec among what its branch changes, found by the project's spec directory: the one it
 * adds, or, for a task that goes on with an existing spec, the first it changes.
 */
export const specPathIn = (
  { addedPaths, changedPaths }: Pick<PushFacts, 'addedPaths' | 'changedPaths'>,
  specDir: string | null
): string | null => {
  if (!specDir) return null;
  const pattern = new RegExp(
    `^${specDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\/$/, '')}/[^/]+\\.md$`
  );
  return [...addedPaths, ...changedPaths].find((path) => pattern.test(path)) ?? null;
};

/** The spec status a task's pull request gets once its result is verified. */
export const implementedStatus = (pullRequest: number) => `Implemented (#${pullRequest})`;

/** What telling Officina's own status commit from any other head reads on GitHub. */
type StatusCommitPort = Pick<GitHubClient, 'commitChanges' | 'readFile'>;

/** What setting the status on a task branch asks of GitHub. */
type SpecStatusPort = StatusCommitPort & Pick<GitHubClient, 'pushFacts' | 'updateFile'>;

const withStatus = (text: string, status: string) =>
  text.replace(/^Status: .*$/m, `Status: ${status}`);

/**
 * Whether the branch head is the status commit an earlier pass wrote but never recorded (the
 * process died, or GitHub's answer was lost after the write landed): its only parent is the
 * expected head and it changes only the spec file, to the expected head's text with this status.
 */
const isOwnStatusCommit = async (
  github: StatusCommitPort,
  input: { ref: RepoRef; head: string; expected: string; path: string; status: string }
): Promise<boolean> => {
  const commit = await github.commitChanges({ ...input.ref, sha: input.head });
  if (commit.parents.length !== 1 || commit.parents[0] !== input.expected) return false;
  if (commit.paths.length !== 1 || commit.paths[0] !== input.path) return false;
  const at = (sha: string) => github.readFile({ ...input.ref, path: input.path, branch: sha });
  const [before, after] = await Promise.all([at(input.expected), at(input.head)]);
  if (!before || !after || after.text === before.text) return false;
  return after.text === withStatus(before.text, input.status);
};

/**
 * Records the branch head as the status commit when it is Officina's own (`isOwnStatusCommit`),
 * so it stands for the task's head. `false`, and nothing recorded, for any other head. With `at`,
 * only while the task is still at that stage and head, under its row lock: a task that moved while
 * GitHub was read keeps what moved it, and `false` says so.
 */
export const recordOwnStatusCommit = async (
  pool: Pool,
  github: StatusCommitPort,
  input: {
    taskId: string;
    ref: RepoRef;
    status: string;
    head: string;
    expected: string;
    path: string;
    at?: { readonly stage: string; readonly headSha: string | null };
  }
): Promise<boolean> => {
  if (!(await isOwnStatusCommit(github, input))) return false;
  const payload = { status: input.status, path: input.path, commitSha: input.head };
  if (!input.at) {
    await recordSpecStatus(pool, input.taskId, payload);
    return true;
  }
  const at = { taskId: input.taskId, ...input.at };
  return (
    (await whileTaskAt(pool, at, (client) => recordSpecStatusIn(client, input.taskId, payload))) !==
    null
  );
};

/**
 * Records the status on a branch whose head is not the expected one. Officina's own status commit,
 * written by an earlier pass whose record was lost, stands for the task's head like any other.
 * Anything else holds commits nobody verified, and a status commit on top of them must not stand
 * for the task's head: recorded once, so the approval that follows sees the mismatch and skips.
 */
const recordUnexpectedHead = async (
  pool: Pool,
  github: SpecStatusPort,
  input: {
    taskId: string;
    ref: RepoRef;
    status: string;
    head: string;
    expected: string | null;
    path: string | null;
  }
): Promise<'updated' | 'moved'> => {
  const { taskId, status, head, expected, path } = input;
  const own =
    expected !== null &&
    path !== null &&
    (await recordOwnStatusCommit(pool, github, { ...input, expected, path }));
  if (own) return 'updated';
  await recordSpecStatus(pool, taskId, { status, path: null, commitSha: null, branchMoved: head });
  return 'moved';
};

/**
 * Commits the spec's new text. A push between reading the branch and writing would put the commit
 * on top of it instead of the `expected` head: such a commit is `unverified`.
 */
const commitStatus = async (
  github: SpecStatusPort,
  input: {
    readonly ref: RepoRef;
    readonly branch: string;
    readonly path: string;
    readonly text: string;
    readonly sha: string;
    readonly status: string;
    readonly expected: string;
  }
): Promise<{ commitSha: string | null; unverified?: string }> => {
  const written = await github.updateFile({
    ...input.ref,
    path: input.path,
    branch: input.branch,
    text: input.text,
    sha: input.sha,
    message: `docs(spec): mark ${input.path.split('/').pop()!.replace(/\.md$/, '')} ${input.status}`
  });
  if (!written?.commitSha) return { commitSha: null };
  return written.parentSha === input.expected
    ? { commitSha: written.commitSha }
    : { commitSha: null, unverified: written.commitSha };
};

/**
 * Sets the spec's `Status:` line on the task branch, once per status. The builder cannot do it: it
 * does not know the pull request number when it pushes.
 */
const writeSpecStatus = async (
  pool: Pool,
  github: SpecStatusPort,
  input: {
    readonly taskId: string;
    readonly ref: RepoRef;
    readonly branch: string;
    readonly base: string;
    readonly specDir: string | null;
    readonly status: string;
  }
): Promise<'updated' | 'unchanged' | 'no_spec' | 'moved'> => {
  if (await hasTaskEvent(pool, input.taskId, 'spec_status_set', { status: input.status })) {
    return 'unchanged';
  }
  const facts = await github.pushFacts({ ...input.ref, base: input.base, branch: input.branch });
  const expected = await expectedHead(pool, input.taskId);
  const path = specPathIn(facts, input.specDir);
  if (facts.headSha !== expected) {
    return recordUnexpectedHead(pool, github, { ...input, head: facts.headSha, expected, path });
  }
  if (!path) return 'no_spec';
  const file = await github.readFile({ ...input.ref, path, branch: input.branch });
  if (!file) return 'no_spec';
  const text = withStatus(file.text, input.status);
  // The commit is recorded so a review of it counts as a review of the task's head: it only
  // changes the spec's status line on top of the work that was reviewed.
  await recordSpecStatus(pool, input.taskId, {
    status: input.status,
    path,
    ...(text === file.text
      ? { commitSha: null }
      : await commitStatus(github, { ...input, path, text, sha: file.sha, expected }))
  });
  return text === file.text ? 'unchanged' : 'updated';
};

/**
 * `writeSpecStatus`, safe when two writers set the same status at once (a hand-in and the
 * catch-up opening the same pull request, or two passes finishing the same verified task): both
 * write on top of the same file and the second gets GitHub's 409, though the status it wanted is
 * on the branch. Writing again reads the branch as it is now and records that commit as the status
 * written (or the branch as moved), so the writer that lost the race still completes.
 */
export const syncSpecStatus = async (
  pool: Pool,
  github: SpecStatusPort,
  input: Parameters<typeof writeSpecStatus>[2]
): ReturnType<typeof writeSpecStatus> => {
  try {
    return await writeSpecStatus(pool, github, input);
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 409) throw error;
    return writeSpecStatus(pool, github, input);
  }
};
