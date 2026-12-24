import type { LearningStatus } from './learnings';
import { RUN_IS_ACTIVE } from './run-status';
import type { Queryable } from './types';

/** How long after a task is done the learner still looks back at it. */
const LOOK_BACK_WINDOW = '14 days';

/** Done tasks the learner has not looked at yet, recent ones only. */
export const listTasksAwaitingLearning = async (
  db: Queryable,
  projectId: string
): Promise<string[]> =>
  (
    await db.query<{ id: string }>(
      `select t.id from tasks t
       where t.project_id = $1 and t.stage = 'done' and t.updated_at > now() - $2::interval
         and not exists (select 1 from runs r where r.task_id = t.id and r.agent_role = 'learner')
       order by t.updated_at`,
      [projectId, LOOK_BACK_WINDOW]
    )
  ).rows.map((row) => row.id);

/** Whether the learner already finished or failed a look at this task; it never looks twice. */
export const learnerHasLooked = async (db: Queryable, taskId: string): Promise<boolean> =>
  Boolean(
    (
      await db.query(
        `select 1 from runs where task_id = $1 and agent_role = 'learner'
           and not (status ${RUN_IS_ACTIVE})`,
        [taskId]
      )
    ).rowCount
  );

/** How many past learnings the learner is told of, the latest ones. */
const PAST_LEARNINGS_TOLD = 40;

/**
 * What the project has already learned or turned down, so the learner does not repeat it; with
 * `asOf`, only what was proposed by then, as a trial replaying a past look back reads it.
 */
export const listRecentLearningTitles = async (db: Queryable, projectId: string, asOf?: Date) =>
  (
    await db.query<{ title: string; status: LearningStatus; file: string }>(
      `select title, status, file from learnings
       where project_id = $1 and ($2::timestamptz is null or created_at <= $2)
       order by created_at desc limit $3`,
      [projectId, asOf ?? null, PAST_LEARNINGS_TOLD]
    )
  ).rows;
