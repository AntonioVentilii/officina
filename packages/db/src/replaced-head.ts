import type { Pool, PoolClient } from 'pg';
import { STANDING_EVENTS } from './github';

/**
 * Whether an update of the branch with the same change has taken this commit's place since the
 * task's last push: a review of it still counts, but its checks say nothing about what would merge.
 * Officina's own status commit takes no place, it holds the same work.
 */
export const isReplacedHead = async (
  db: Pool | PoolClient,
  taskId: string,
  commitId: string
): Promise<boolean> =>
  Boolean(
    (
      await db.query(
        `with carried as (
           select e.id, e.payload->>'headSha' as sha from tasks t, task_events e
           where t.id = $1 and e.type = 'head_carried' and ${STANDING_EVENTS}
           order by e.id desc limit 1)
         select 1 from carried where sha <> $2 and not exists (
           select 1 from task_events own where own.task_id = $1 and own.id > carried.id
             and own.type = 'spec_status_set' and own.payload->>'commitSha' = $2)`,
        [taskId, commitId]
      )
    ).rowCount
  );
