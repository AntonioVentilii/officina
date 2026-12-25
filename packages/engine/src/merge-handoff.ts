import { ENGINE, errorText, type Actor } from '@officina/core';
import {
  appendTaskEvent,
  autoMergeSpent,
  hasEventSinceMerging,
  hasTaskEvent,
  loadTaskContext,
  whileTaskAt,
  type StoredTaskContext
} from '@officina/db';
import type { Pool } from 'pg';
import { freeOfHold, hasPendingBotComments } from './github-feedback';

/**
 * Records that the pull request holds a commit nobody verified, once per such head: it must not be
 * merged until the commits are reviewed, and any auto-merge is turned off (`cancelStaleAutoMerges`).
 */
export const holdMerge = async (
  pool: Pool,
  input: { taskId: string; pullRequest: number; head: string }
) => {
  if (await hasTaskEvent(pool, input.taskId, 'merge_held', { headSha: input.head })) return;
  await appendTaskEvent(pool, {
    taskId: input.taskId,
    actor: ENGINE,
    type: 'merge_held',
    payload: { pullRequest: input.pullRequest, headSha: input.head }
  });
};

/**
 * Records, once per time the task reaches merging, that the engine's part is over and GitHub will
 * not merge on its own: the pull request waits for a person to merge it. The board and the
 * timeline say whose turn it is from this. Only while the task is still in merging at the head it
 * was checked at and nobody holds it, under its row lock, so a task sent back or paused meanwhile is
 * never left to a person.
 */
export const awaitMerge = async (
  pool: Pool,
  input: { taskId: string; taskHead: string | null; pullRequest: number }
) => {
  const at = { taskId: input.taskId, stage: 'merging', headSha: input.taskHead };
  await whileTaskAt(pool, at, async (client) => {
    if (!freeOfHold(await loadTaskContext(client, input.taskId))) return;
    if (await hasEventSinceMerging(client, input.taskId, ['awaiting_merge'])) return;
    await appendTaskEvent(client, {
      taskId: input.taskId,
      actor: ENGINE,
      type: 'awaiting_merge',
      payload: { pullRequest: input.pullRequest }
    });
  });
};

/**
 * Turns on GitHub's auto-merge, pinned to the verified head, so checks, resolved threads and any
 * required review still decide when it lands: as the verifier, or as the App for a result that
 * skipped people's verification. Tried once per time the task reaches merging, and again after a
 * hold turned it off while a review bot's comment settled (`autoMergeSpent`). A failure may
 * still have turned it on (the request reached GitHub but the answer did not), so it is recorded
 * as unsettled and `cancelStaleAutoMerges` turns it off before a person is asked to merge.
 *
 * `false` says nothing was asked of GitHub and nothing should follow: a review bot's comment is
 * still settling, or the task moved, or is blocked or paused. The comments are checked after the
 * attempt: the webhook records a comment before the hold it turns auto-merge off for, so a hold seen
 * here comes with its comment, and auto-merge stays off until it is dealt with.
 *
 * Only while the task is still in merging at the head it was checked at, under its row lock, and
 * every check with it: a review that sends the work back meanwhile waits for the attempt to be
 * recorded, and then turns auto-merge off, and a second pass waits for it and then finds it.
 * Nothing is asked of GitHub once the task has moved or a person holds it.
 */
export const autoMergeOnGitHub = async (
  pool: Pool,
  input: {
    context: StoredTaskContext;
    taskHead: string | null;
    actor: Actor;
    merge: () => Promise<'auto_merge' | 'merged'>;
  }
): Promise<boolean> => {
  const taskId = input.context.task.id;
  const at = { taskId, stage: 'merging', headSha: input.taskHead };
  const tried = await whileTaskAt(pool, at, async (client) => {
    if (!freeOfHold(await loadTaskContext(client, taskId))) return false;
    if (await autoMergeSpent(client, taskId)) return true;
    if (await hasPendingBotComments(client, input.context)) return false;
    try {
      const merge = await input.merge();
      await appendTaskEvent(client, {
        taskId,
        actor: input.actor,
        type: 'github_auto_merge',
        payload: { merge }
      });
    } catch (error) {
      await appendTaskEvent(client, {
        taskId,
        actor: input.actor,
        type: 'github_auto_merge_failed',
        payload: { error: errorText(error) }
      });
    }
    return true;
  });
  return tried ?? false;
};
