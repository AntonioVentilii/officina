/**
 * A run an agent still holds: the status a run leaves only when it ends. Written once here, as a
 * test on a run's status and as a SQL fragment for `status ${RUN_IS_ACTIVE}`, in a module of its
 * own so any db module can use it without importing another.
 */
const ACTIVE_STATUS = 'running';

/** Whether a run read from the database is still held by its agent. */
export const stillRunning = (run: { readonly status: string }): boolean =>
  run.status === ACTIVE_STATUS;

export const RUN_IS_ACTIVE = `= '${ACTIVE_STATUS}'`;

/**
 * Whether the task took the result of the run `r`, as a SQL condition over `runs r`, whatever became
 * of the run since: a pause or a process that ends can stop a run after its result was applied and
 * before it is finished. For a reader that takes the latest such run: applying a result leaves an
 * event by the run's own role in the same transaction, and a role has one run at a time, so an event
 * since the latest run was claimed is its own. A discarded result leaves none.
 */
export const RUN_WAS_APPLIED = `(r.status = 'succeeded' or exists (
  select 1 from task_events e where e.task_id = r.task_id
    and e.actor->>'role' = r.agent_role and e.created_at >= r.created_at))`;
