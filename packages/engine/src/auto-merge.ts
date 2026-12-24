import { ENGINE } from '@officina/core';
import { appendTaskEvent, listStaleAutoMerges, type ApplyResult } from '@officina/db';
import type { GitHubClient, RepoRef } from '@officina/github';
import type { Pool } from 'pg';

/**
 * Turns a task's auto-merge off on GitHub and records it in the task's trail, which is what tells
 * `cancelStaleAutoMerges` it is off. Throws when GitHub refuses, so nothing is recorded.
 */
export const cancelTaskAutoMerge = async (
  pool: Pool,
  github: Pick<GitHubClient, 'cancelAutoMerge'>,
  task: { id: string; installationId: number; repo: string; pullRequest: number }
) => {
  await github.cancelAutoMerge({
    installationId: task.installationId,
    repo: task.repo,
    pullRequest: task.pullRequest
  });
  await appendTaskEvent(pool, {
    taskId: task.id,
    actor: ENGINE,
    type: 'github_auto_merge_cancelled',
    payload: { pullRequest: task.pullRequest }
  });
};

/**
 * Turns auto-merge off, until GitHub confirms it, on every task of a project whose trail may have
 * it on (turned on, or an attempt with an unknown outcome) when it must not be: the task left
 * merging (sent back to building, or cancelled), the attempt failed, or the pull request was held
 * for commits nobody verified. The webhook that moved a task already tried once; this makes it
 * stick when that call failed.
 */
export const cancelStaleAutoMerges = async (
  pool: Pool,
  github: Pick<GitHubClient, 'cancelAutoMerge'>,
  projectId: string
) => {
  const stale = await listStaleAutoMerges(pool, projectId);
  const failures: string[] = [];
  for (const task of stale) {
    try {
      await cancelTaskAutoMerge(pool, github, task);
    } catch (error) {
      failures.push(`${task.repo}#${task.pullRequest}: ${(error as Error).message}`);
    }
  }
  if (failures.length) throw new Error(`auto-merge still on: ${failures.join('; ')}`);
};

/**
 * Turns auto-merge off when a command just moved a task out of `merging`, whatever moved it (a
 * review, failing checks, a push from outside): a person may have turned it on on GitHub, which
 * leaves no trail in Officina, and the work must be checked again before anything lands. A failure
 * is left to `cancelStaleAutoMerges`, which retries while the task's trail records auto-merge as on.
 */
export const stopAutoMergeOnLeaving = async (
  pool: Pool,
  github: Pick<GitHubClient, 'cancelAutoMerge'>,
  input: { readonly taskId: string; readonly ref: RepoRef; readonly pullRequest: number },
  result: ApplyResult
) => {
  const leftMerging =
    result.ok &&
    result.events.some((event) => event.type === 'stage_changed' && event.from === 'merging');
  if (leftMerging) await holdAutoMerge(pool, github, input);
};

/**
 * Turns auto-merge off and records it, whatever turned it on: as soon as something that may send
 * the work back appears, GitHub must not land the head first. A failure is left to
 * `cancelStaleAutoMerges`.
 */
export const holdAutoMerge = async (
  pool: Pool,
  github: Pick<GitHubClient, 'cancelAutoMerge'>,
  input: { readonly taskId: string; readonly ref: RepoRef; readonly pullRequest: number }
) => {
  try {
    await cancelTaskAutoMerge(pool, github, {
      id: input.taskId,
      ...input.ref,
      pullRequest: input.pullRequest
    });
  } catch {
    // Left to `cancelStaleAutoMerges`.
  }
};
