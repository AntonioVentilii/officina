import type { Pool, PoolClient } from 'pg';
import { sinceHandoff } from './github';

/**
 * The engine's latest word on the merge of a task `t` since it handed it over: held for commits
 * nobody verified, left to a person, or handed to GitHub. A word ends the one before it.
 */
const lastWord = (task: string): string =>
  `from task_events word where word.task_id = ${task}
    and word.type in ('awaiting_merge', 'merge_held', 'github_auto_merge')
    and word.id > ${sinceHandoff(task)}
    order by word.id desc limit 1`;

/** Whether that word is to hold it: the branch then has commits nobody verified. */
export const mergeIsHeld = (task: string): string =>
  `coalesce((select word.type = 'merge_held' ${lastWord(task)}), false)`;

/** Whether that word is to leave it to a person. */
export const mergeIsLeftToPeople = (task: string): string =>
  `coalesce((select word.type = 'awaiting_merge' ${lastWord(task)}), false)`;

export interface MergeWord {
  readonly type: string;
  /** The head a merge is held for. */
  readonly headSha: string | null;
}

export const lastMergeWord = async (
  db: Pool | PoolClient,
  taskId: string
): Promise<MergeWord | null> =>
  (
    await db.query<MergeWord>(
      `select word.type, word.payload->>'headSha' as "headSha" ${lastWord('$1')}`,
      [taskId]
    )
  ).rows[0] ?? null;
