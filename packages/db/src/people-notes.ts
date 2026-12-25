import type { Pool } from 'pg';
import { SINCE_LAST_BUILD } from './runs';

export interface PlanVersion {
  readonly version: number;
  readonly body: string;
  /** What people asked to change in it, or in what was built from it, oldest first. */
  readonly changes: readonly string[];
}

/**
 * The plan the spec agent wrote last, and before it, when that one is a proposed split, the last
 * plan written whole: a split sent back is written again from what it was to divide.
 */
export const lastPlans = async (pool: Pool, taskId: string): Promise<PlanVersion[]> =>
  (
    await pool.query<PlanVersion>(
      `select s.version, s.body, array(
         select asked.payload->>'note' from task_events asked
         where asked.task_id = $1 and asked.type = 'changes_requested'
           and s.version = (select (written.payload->>'version')::integer from task_events written
             where written.task_id = $1 and written.type = 'spec_versioned' and written.id < asked.id
             order by written.id desc limit 1)
         order by asked.id
       ) as changes
       from spec_versions s
       where s.task_id = $1 and s.version in (
         (select max(version) from spec_versions where task_id = $1),
         (select max(version) from spec_versions where task_id = $1 and split is null)
       )
       order by s.version`,
      [taskId]
    )
  ).rows;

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
         and answered.id > (select coalesce(
             max(id) filter (where payload->>'to' = 'ready'), max(id), 0) from task_events
           where task_id = $1 and type = 'stage_changed' and payload->>'from' = 'spec_review')
       order by answered.id`,
      [taskId]
    )
  ).rows;
