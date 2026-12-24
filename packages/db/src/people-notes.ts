import type { Pool } from 'pg';
import { SINCE_LAST_BUILD } from './runs';

/**
 * What people asked to change since the spec agent wrote its last plan, oldest first: in the plan
 * itself, or in what was built from it.
 */
export const changesAskedOfPlan = async (pool: Pool, taskId: string): Promise<string[]> =>
  (
    await pool.query<{ note: string }>(
      `select payload->>'note' as note from task_events
       where task_id = $1 and type = 'changes_requested'
         and id > coalesce((select max(id) from task_events
           where task_id = $1 and type = 'spec_versioned'), 0)
       order by id`,
      [taskId]
    )
  ).rows.map((row) => row.note);

export interface AnsweredQuestion {
  readonly question: string;
  readonly answer: string;
}

/**
 * What was asked during the build and people answered since the plan was approved, oldest first; with
 * `last_build`, only since the builder last pushed or finished a round unchanged too. What the spec
 * agent asked is left out: the thread it reads holds that whole. The answer to one part of a handoff is only in the
 * thread, as the comment written in its event's own transaction, so at the same time.
 */
export const answersToBuild = async (
  pool: Pool,
  taskId: string,
  since: 'plan' | 'last_build'
): Promise<AnsweredQuestion[]> =>
  (
    await pool.query<AnsweredQuestion>(
      `select asked.question, coalesce(answered.payload->>'answer', said.body) as answer
       from task_events answered
       cross join lateral (
         select payload->'blocked'->>'question' as question, actor->>'role' as role from task_events
         where task_id = answered.task_id and type = 'blocked' and id < answered.id
         order by id desc limit 1
       ) asked
       left join comments said
         on said.task_id = answered.task_id and said.created_at = answered.created_at
       where answered.task_id = $1 and answered.type in ('unblocked', 'question_part_answered')
         and asked.role is distinct from 'spec'
         ${since === 'last_build' ? `and answered.id in (select id from task_events where task_id = $1 and ${SINCE_LAST_BUILD})` : ''}
         and answered.id > coalesce((select max(id) from task_events
           where task_id = $1 and type = 'stage_changed' and payload->>'from' = 'spec_review'), 0)
       order by answered.id`,
      [taskId]
    )
  ).rows;
