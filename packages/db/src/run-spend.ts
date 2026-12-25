import type { RunUsage } from '@officina/core';
import type { Pool } from 'pg';
import { RUN_IS_ACTIVE } from './run-status';

/**
 * What the task's agent runs cost that finished since the engine last held it for its spend
 * (`spend_limit`), so a maintainer's answer lets the agents spend the budget again, and a run still
 * going at the hold counts in the next window. The learner runs once the task is done, under its
 * own cap, and is not counted.
 */
export const taskSpendCents = async (db: Pool, taskId: string): Promise<number> =>
  Number(
    (
      await db.query<{ cents: string }>(
        `select coalesce(sum(list_cost_cents), 0) as cents from runs
         where task_id = $1 and agent_role <> 'learner'
           and coalesce(finished_at, created_at) > coalesce(
             (select max(created_at) from task_events
              where task_id = $1 and type = 'guardrail_tripped'
                and payload->>'guardrail' = 'spend_limit'),
             '-infinity')`,
        [taskId]
      )
    ).rows[0]!.cents
  );

/**
 * The runs that ended a moment ago with a session whose cost was never read: the API did not answer
 * as the step ended, or the run was failed outside its step. A session takes a little to add up what
 * it used, so one that has just ended is left for a later pass; past an hour they are given up.
 */
export const runsWithUnreadCost = async (
  db: Pool
): Promise<{ readonly id: string; readonly sessionId: string }[]> =>
  (
    await db.query<{ id: string; sessionId: string }>(
      `select id, external_id as "sessionId" from runs
       where external_id is not null and list_cost_cents is null and not (status ${RUN_IS_ACTIVE})
         and finished_at between now() - interval '1 hour' and now() - interval '30 seconds'
       order by finished_at limit 20`
    )
  ).rows;

/** Records what a run's session used, once read after the run ended; a cost already there stays. */
export const recordRunUsage = async (
  db: Pool,
  runId: string,
  { costCents, tokens }: RunUsage
): Promise<void> => {
  await db.query(
    `update runs set list_cost_cents = $2, input_tokens = $3, output_tokens = $4,
       cache_read_tokens = $5, cache_write_tokens = $6
     where id = $1 and list_cost_cents is null`,
    [
      runId,
      costCents,
      tokens?.input ?? null,
      tokens?.output ?? null,
      tokens?.cacheRead ?? null,
      tokens?.cacheWrite ?? null
    ]
  );
};
