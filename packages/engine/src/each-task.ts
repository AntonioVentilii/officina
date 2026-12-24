import { errorText } from '@officina/core';

/** A task that failed its share of a scheduler pass, for the log; the next pass tries it again. */
export interface TaskFailure {
  readonly taskId: string;
  readonly error: string;
}

/**
 * Runs one task's share of a scheduler pass for each task (or its id) in turn, each on its own: one that throws
 * is returned with its error and the tasks after it still run, so a single broken task never holds
 * up the rest of its project on every pass.
 */
export const eachTaskOnItsOwn = async <T extends string | { readonly id: string }>(
  tasks: readonly T[],
  work: (task: T) => Promise<unknown>
): Promise<TaskFailure[]> => {
  const failures: TaskFailure[] = [];
  for (const task of tasks) {
    try {
      await work(task);
    } catch (error) {
      const taskId = typeof task === 'string' ? task : task.id;
      failures.push({ taskId, error: errorText(error) });
    }
  }
  return failures;
};
