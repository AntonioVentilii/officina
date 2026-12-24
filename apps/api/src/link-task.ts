import { can, type LinkProblem } from '@officina/core';
import { findTaskIdByNumber, inTransaction, loadProjectMember, setTaskLinks } from '@officina/db';
import type { Pool } from 'pg';
import { tasksInWords } from './build-wait';
import { TaskCommandError } from './task-errors';
import { resolveTarget, type Target } from './task-target';

const LINK_PROBLEM_TEXT: Record<LinkProblem, string> = {
  self: 'a task cannot be its own parent or wait for itself',
  task_started: 'links change only until the task is ready; this one is already past it',
  parent_started:
    'the parent is already past ready; a task is linked to a parent before it is built',
  nested: 'sub-tasks go one level deep: the parent has a parent, or the task has sub-tasks itself',
  split_proposed:
    'the task proposes a split, whose sub-tasks would go a second level deep; decide on the split first',
  dependency_closed: 'a task cannot wait for a task that was cancelled or declined',
  cycle: 'these links would make the tasks wait for each other forever'
};

/** A task's links in one line, as `task link` prints them. */
const linkSummary = (number: number, parent: number | undefined, after: readonly number[]) => {
  const waited = [...new Set(after)].sort((a, b) => a - b);
  const parts = [
    ...(parent === undefined ? [] : [`parent task ${parent}`]),
    ...(waited.length ? [`waits for ${tasksInWords(waited)}`] : [])
  ];
  return `Task #${number}: ${parts.join(', ') || 'no links'}.`;
};

/**
 * Sets a task's parent and the tasks it waits for, replacing its earlier links; with neither, it
 * removes them. Only who may triage links tasks, and only before they are built.
 */
export const linkTask = async (
  pool: Pool,
  input: Target & {
    readonly number: number;
    readonly parent?: number | undefined;
    readonly after: readonly number[];
  }
): Promise<string> => {
  const { projectId, memberId, actor } = await resolveTarget(pool, input);
  const member = await loadProjectMember(pool, projectId, memberId);
  if (!member || !can(member, 'triage'))
    throw new TaskCommandError('only maintainers and owners link tasks', 403);
  const idOf = async (number: number) => {
    const id = await findTaskIdByNumber(pool, projectId, number);
    if (!id) throw new TaskCommandError(`task #${number} not found`, 404);
    return id;
  };
  const taskId = await idOf(input.number);
  const parentId = input.parent === undefined ? null : await idOf(input.parent);
  const after = await Promise.all(input.after.map(idOf));
  const { problem } = await inTransaction(pool, (client) =>
    setTaskLinks(client, { projectId, taskId, parentId, after, actor })
  );
  if (problem) throw new TaskCommandError(LINK_PROBLEM_TEXT[problem]);
  return linkSummary(input.number, input.parent, input.after);
};
