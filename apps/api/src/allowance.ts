import type { Task } from '@officina/core';
import type { TaskEventRow } from '@officina/db';
import { nameOf } from './labels';

/**
 * The size allowed for this task over its lane's limit, who allowed it and when, while it is in force:
 * only in the lane it was granted in, as the size check reads it. It says how much the task may
 * change, not what, so everyone who sees the task sees it.
 */
export const allowanceView = (
  task: Pick<Task, 'diffAllowance' | 'lane'>,
  events: readonly TaskEventRow[],
  names: ReadonlyMap<string, string>
) => {
  const allowance = task.diffAllowance;
  if (!allowance || allowance.lane !== task.lane) return null;
  const granted = events.filter((event) => event.type === 'diff_allowed').at(-1);
  return {
    lines: allowance.lines,
    lane: allowance.lane,
    by: nameOf(names, allowance.memberId),
    at: granted?.createdAt ?? null
  };
};

/** The allowance in force, in the words the CLI and the Claude connector write it. */
export const allowanceText = (allowance: NonNullable<ReturnType<typeof allowanceView>>): string =>
  `Size allowed for this task: up to ${allowance.lines} lines in the ${allowance.lane} lane, by ${allowance.by}${allowance.at ? ` on ${allowance.at.toISOString().slice(0, 10)}` : ''}. Every other task keeps the lane's limit.`;
