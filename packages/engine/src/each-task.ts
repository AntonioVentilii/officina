import { errorText } from '@officina/core';

/** What failed in one item's share of a scheduler pass, named as the log names the item. */
export type NamedFailure<Name> = Name & { readonly error: string };

/** A task that failed its share of a scheduler pass, for the log; the next pass tries it again. */
export type TaskFailure = NamedFailure<{ readonly taskId: string }>;

/**
 * Runs `work` on each item in turn, each on its own: one that throws is returned with its error and
 * the items after it still run, so a single broken one never holds up the rest on every pass.
 */
export const eachOnItsOwn = async <Item, Name extends object>(
  items: readonly Item[],
  nameOf: (item: Item) => Name,
  work: (item: Item) => Promise<unknown>
): Promise<NamedFailure<Name>[]> => {
  const failures: NamedFailure<Name>[] = [];
  for (const item of items) {
    try {
      await work(item);
    } catch (error) {
      failures.push({ ...nameOf(item), error: errorText(error) });
    }
  }
  return failures;
};

/** Runs one task's share of a scheduler pass for each task, as `eachOnItsOwn` does. */
export const eachTaskOnItsOwn = (
  taskIds: readonly string[],
  work: (taskId: string) => Promise<unknown>
): Promise<TaskFailure[]> => eachOnItsOwn(taskIds, (taskId) => ({ taskId }), work);
