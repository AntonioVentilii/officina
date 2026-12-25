import { ENGINE } from '@officina/core';
import type { Pool, PoolClient } from 'pg';
import { appendTaskEvent } from './task-history';
import { inTransaction } from './transactions';

/**
 * Whether the task's branch carries this spec status, as far as Officina knows: set since the last
 * push or head carried, since a new head may no longer hold the commit that set it.
 */
export const specStatusIsSet = async (
  db: Pool | PoolClient,
  taskId: string,
  status: string
): Promise<boolean> =>
  Boolean(
    (
      await db.query(
        `select 1 from task_events where task_id = $1 and type = 'spec_status_set'
           and payload->>'status' = $2
           and id > coalesce((select max(id) from task_events
             where task_id = $1 and type in ('pushed', 'head_carried')), 0)`,
        [taskId, status]
      )
    ).rowCount
  );

/**
 * Records the spec status a task's branch carries (`spec_status_set`), once per status and head, checked
 * under the task's row lock: two openings of the same pull request that both reach the status
 * leave one entry, and `false` says it was already recorded.
 */
export const recordSpecStatus = (
  pool: Pool,
  taskId: string,
  payload: { readonly status: string } & Record<string, unknown>
): Promise<boolean> => inTransaction(pool, (client) => recordSpecStatusIn(client, taskId, payload));

/** `recordSpecStatus` in the caller's transaction, as part of work under the task's row lock. */
export const recordSpecStatusIn = async (
  client: PoolClient,
  taskId: string,
  payload: { readonly status: string } & Record<string, unknown>
): Promise<boolean> => {
  await client.query('select 1 from tasks where id = $1 for update', [taskId]);
  if (await specStatusIsSet(client, taskId, payload.status)) return false;
  await appendTaskEvent(client, { taskId, actor: ENGINE, type: 'spec_status_set', payload });
  return true;
};
