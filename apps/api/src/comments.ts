import {
  INPUT_LIMITS,
  TERMINAL_STAGES,
  can,
  guardsAddedBy,
  parseProjectConfig,
  readsTask,
  type Task
} from '@officina/core';
import {
  addComment,
  applyCommand,
  findTaskIdByNumber,
  loadProjectConfig,
  loadProjectMember,
  loadTask
} from '@officina/db';
import type { Pool } from 'pg';
import { z } from 'zod';
import { ERROR_TEXT, TaskCommandError } from './task-errors';
import { actorOf, type ProjectActor } from './task-target';

/** What a comment says, held to the same limit from the board and Claude. */
export const commentSchema = z.strictObject({
  body: z.string().trim().min(1).max(INPUT_LIMITS.comment)
});

/**
 * Writes a member's comment. Words that guard the task by the request's rule apply that guard in the
 * same transaction; words that guard nothing new, or a closed task nothing runs on any more, change
 * no task.
 */
const writeComment = async (
  pool: Pool,
  input: ProjectActor & { readonly taskId: string; readonly task: Task; readonly text: string }
): Promise<void> => {
  const actor = actorOf(input);
  const config = parseProjectConfig(await loadProjectConfig(pool, input.projectId));
  const guards = config.ok ? guardsAddedBy(input.task, config.config, input.text) : [];
  if (TERMINAL_STAGES.has(input.task.stage) || !guards.length) {
    await addComment(pool, input.taskId, actor, input.text);
    return;
  }
  const result = await applyCommand(pool, {
    taskId: input.taskId,
    command: { type: 'guard_words', text: input.text },
    actor,
    onApplied: (client) => addComment(client, input.taskId, actor, input.text)
  });
  if (!result.ok) throw new TaskCommandError(ERROR_TEXT[result.error]);
};

/** A member's comment on a task's conversation; watchers read but do not comment. */
export const commentAs = async (
  pool: Pool,
  input: ProjectActor & { readonly number: number; readonly text: string }
): Promise<void> => {
  const member = await loadProjectMember(pool, input.projectId, input.memberId);
  if (!member || !can(member, 'comment'))
    throw new TaskCommandError('watchers can read but not comment', 403);
  const taskId = await findTaskIdByNumber(pool, input.projectId, input.number);
  const stored = taskId ? await loadTask(pool, taskId) : null;
  if (!taskId || !stored) throw new TaskCommandError('task not found', 404);
  if (!readsTask(member, stored.task))
    throw new TaskCommandError('only members who may read this task can comment on it', 403);
  await writeComment(pool, { ...input, taskId, task: stored.task });
};
