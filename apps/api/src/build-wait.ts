import { buildWait, type BuildWait, type Task } from '@officina/core';
import { buildLinksOf } from '@officina/db';
import type { Pool } from 'pg';

/** Tasks by number in words: "task 3", "task 3 and task 4", "task 3, task 4 and task 5". */
export const tasksInWords = (numbers: readonly number[]): string => {
  const named = numbers.map((number) => `task ${number}`);
  return named.length < 2 ? named.join('') : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`;
};

const mergedFirst = (numbers: readonly number[]): string =>
  `Builds once ${tasksInWords(numbers)} ${numbers.length > 1 ? 'are' : 'is'} merged`;

/** What a ready task waits for before it is built, in words, for the board, the CLI and Claude. */
export const buildWaitLabel = (wait: BuildWait): string => {
  switch (wait.kind) {
    case 'subtasks':
      return `Built through its sub-tasks: ${tasksInWords(wait.numbers)}`;
    case 'subtasks_closed':
      return `Never built itself: its sub-tasks (${tasksInWords(wait.numbers)}) are closed`;
    case 'after':
      return mergedFirst(wait.numbers);
    case 'shared_paths':
      return `${mergedFirst(wait.numbers)}: they change the same files`;
  }
};

/** What a task waits for before it is built, read only for a task at `ready`. */
export const readyWait = async (
  pool: Pool,
  task: { readonly id: string; readonly stage: Task['stage'] }
): Promise<BuildWait | null> =>
  task.stage === 'ready' ? buildWait(await buildLinksOf(pool, task.id)) : null;
