import { ENGINE, type Task } from '@officina/core';
import { appendTaskEvent, applyCommand, hasTaskEvent, type ApplyResult } from '@officina/db';
import type { GitHubClient, RepoRef } from '@officina/github';
import type { Pool } from 'pg';

type ChecksPort = Pick<GitHubClient, 'failedChecks'>;

/** Where the checks of a task's head are read. */
export interface HeadSource {
  readonly taskId: string;
  readonly ref: RepoRef;
  readonly branch: string;
}

/** Whether an earlier read of the checks on this commit failed and none has answered since. */
const isUnread = async (pool: Pool, taskId: string, headSha: string): Promise<boolean> =>
  (await hasTaskEvent(pool, taskId, 'checks_unread', { headSha })) &&
  !(await hasTaskEvent(pool, taskId, 'checks_read', { headSha }));

const recordRead = (
  pool: Pool,
  taskId: string,
  type: 'checks_unread' | 'checks_read',
  headSha: string
) => appendTaskEvent(pool, { taskId, actor: ENGINE, type, payload: { headSha } });

/**
 * Sends the work back when checks already failed on `sha`: the task's head, or the commit that
 * stands for it. `null` when nothing failed. GitHub reported those checks before the task held the
 * commit and will not report them again, so a read that fails is recorded on the task, for
 * `sendBackUnreadChecks` to do.
 */
export const sendBackIfRed = async (
  pool: Pool,
  github: ChecksPort,
  source: HeadSource,
  head: { readonly sha: string; readonly taskHead: string }
): Promise<ApplyResult | null> => {
  let failures: readonly string[];
  try {
    failures = await github.failedChecks({ ...source.ref, sha: head.sha, branch: source.branch });
  } catch (error) {
    if (!(await hasTaskEvent(pool, source.taskId, 'checks_unread', { headSha: head.sha })))
      await recordRead(pool, source.taskId, 'checks_unread', head.sha);
    throw error;
  }
  const sentBack = failures.length
    ? await applyCommand(pool, {
        taskId: source.taskId,
        command: { type: 'ci_failed', headSha: head.taskHead, details: failures.join('; ') },
        actor: ENGINE
      })
    : null;
  // Whoever repeated the read, an earlier one that failed is made up for.
  if (sentBack?.ok !== false && (await isUnread(pool, source.taskId, head.sha)))
    await recordRead(pool, source.taskId, 'checks_read', head.sha);
  return sentBack;
};

/**
 * Sends a head that just reached review back to the builder when its checks are already red:
 * GitHub reported them before any task held that commit (a push from outside, a hand-in, or a
 * build whose checks failed before its push was applied), and nothing will report them again.
 * `null` when the head did not reach review or nothing failed on it.
 */
export const sendBackRedChecks = async (
  pool: Pool,
  github: ChecksPort,
  source: HeadSource,
  task: Task
): Promise<ApplyResult | null> =>
  task.stage === 'reviewing' && task.headSha
    ? sendBackIfRed(pool, github, source, { sha: task.headSha, taskHead: task.headSha })
    : null;

/**
 * Reads the checks an earlier read of the task's head left unread (`checks_unread`), and sends the
 * work back when they are red. `standing` is the commit that stands for the head on the branch.
 */
export const sendBackUnreadChecks = async (
  pool: Pool,
  github: ChecksPort,
  source: HeadSource,
  heads: { readonly taskHead: string; readonly standing: string }
): Promise<ApplyResult | null> => {
  for (const sha of new Set([heads.taskHead, heads.standing])) {
    if (!(await isUnread(pool, source.taskId, sha))) continue;
    const sentBack = await sendBackIfRed(pool, github, source, { sha, taskHead: heads.taskHead });
    if (sentBack) return sentBack;
  }
  return null;
};
