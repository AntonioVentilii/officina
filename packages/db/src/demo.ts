import type { Pool } from 'pg';
import { RUN_IS_ACTIVE } from './run-status';

/*
 * The demo workshop's writes that no real flow makes: `bun run dev` seeds a throwaway local
 * database with them, so the board shows plausible times. Nothing else may call these.
 */

/** Empties a throwaway database, so the migrations and the demo seed start from nothing. */
export const resetDemoSchema = async (pool: Pool): Promise<void> => {
  await pool.query('drop schema public cascade; create schema public;');
};

/** A demo run that started six minutes ago in a session of its own. */
export const backdateDemoRunStart = async (
  pool: Pool,
  runId: string,
  externalId: string
): Promise<void> => {
  await pool.query(
    "update runs set external_id = $2, started_at = now() - interval '6 minutes' where id = $1",
    [runId, externalId]
  );
};

/** A finished demo run that took a little over four minutes. */
export const setDemoRunDuration = async (pool: Pool, runId: string): Promise<void> => {
  await pool.query(
    "update runs set finished_at = started_at + interval '4 minutes 12 seconds' where id = $1",
    [runId]
  );
};

/**
 * Spreads each task's history over the last days, keeping its order and ending before now. The
 * audit tables refuse updates, so this throwaway database skips their triggers for the rewrite.
 */
export const spreadDemoHistory = async (pool: Pool): Promise<void> => {
  const client = await pool.connect();
  try {
    await client.query('set session_replication_role = replica');
    await client.query(`
      update tasks set created_at = now() - interval '10 hours' - random() * interval '4 days'`);
    // Each run right after the last event recorded before it, read before the events move too.
    await client.query(`
      with placed as (
        select r.id, t.created_at + seen.events * interval '23 minutes'
          + row_number() over (partition by r.task_id, seen.events order by r.created_at)
            * interval '5 minutes' as at
        from runs r join tasks t on t.id = r.task_id
        cross join lateral (select count(*) as events from task_events e
          where e.task_id = r.task_id and e.created_at < r.created_at) seen
      )
      update runs r set
        created_at = p.at,
        started_at = case when r.status ${RUN_IS_ACTIVE} then now() - interval '6 minutes'
                          else p.at end,
        finished_at = case when r.status ${RUN_IS_ACTIVE} then null
                           else p.at + interval '4 minutes 12 seconds' end
      from placed p where p.id = r.id`);
    await client.query(`
      with ordered as (
        select e.id, t.created_at
          + row_number() over (partition by e.task_id order by e.id) * interval '23 minutes' as at
        from task_events e join tasks t on t.id = e.task_id
      )
      update task_events e set created_at = o.at from ordered o where o.id = e.id`);
    await client.query(`
      update comments c set created_at = t.created_at from tasks t where t.id = c.task_id`);
    await client.query(`
      update spec_versions s set created_at = t.created_at + interval '40 minutes'
      from tasks t where t.id = s.task_id`);
  } finally {
    await client.query('reset session_replication_role');
    client.release();
  }
};

/** The demo runs still in progress, which the simulated agents keep busy. */
export const listRunningDemoRuns = async (pool: Pool): Promise<string[]> =>
  (await pool.query<{ id: string }>(`select id from runs where status ${RUN_IS_ACTIVE}`)).rows.map(
    (row) => row.id
  );
