import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { ENGINE } from '@officina/core';
import { appendTaskEvent, linkPullRequest } from '@officina/db';
import { Pool } from 'pg';
import {
  applyOrThrow,
  createReadyTask,
  createTaskInMerging,
  resetAndSeed,
  type Seeded
} from '../../db/test/seed';
import { cancelStaleAutoMerges, collectDueSteps, requestCopilotReviews } from '../src';
import { gitHubWith } from './fake-github';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('a pass where one task throws', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  test('still dispatches the tasks after it, and says which one threw', async () => {
    const broken = await createReadyTask(pool, seeded, 'Broken', ['src/a.ts']);
    const healthy = await createReadyTask(pool, seeded, 'Healthy', ['src/b.ts']);
    await pool.query(`
      create function refuse_broken() returns trigger language plpgsql as
        $$ begin raise exception 'the store refused the task'; end $$;
      create trigger refuse_broken before insert on task_events for each row
        when (new.task_id = '${broken.id}') execute function refuse_broken();`);
    expect(await collectDueSteps({ pool }, seeded.projectId)).toEqual({
      dispatched: [healthy.id],
      due: [{ taskId: healthy.id, role: 'builder' }],
      failures: [{ taskId: broken.id, error: 'the store refused the task' }]
    });
  });

  test("still asks Copilot to review the other tasks' pull requests", async () => {
    await pool.query(
      `update projects set config = jsonb_set(config, '{pull_request}', '{"copilot_review": true}')
       where id = $1`,
      [seeded.projectId]
    );
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    // An id the database refuses fails that task's share of the pass, as a lost connection would.
    const failures = await requestCopilotReviews(pool, ['not-a-task', taskId]);
    expect(failures.map((failure) => failure.taskId)).toEqual(['not-a-task']);
    const { rowCount } = await pool.query(
      "select 1 from task_events where task_id = $1 and type = 'github_copilot_review_failed'",
      [taskId]
    );
    expect(rowCount).toBe(1);
  });

  test("still turns auto-merge off on the other tasks' pull requests", async () => {
    await pool.query('update projects set github_installation_id = 99 where id = $1', [
      seeded.projectId
    ]);
    const sentBack = async (pullRequest: number) => {
      const taskId = await createTaskInMerging(pool, seeded);
      await linkPullRequest(pool, taskId, pullRequest);
      await appendTaskEvent(pool, {
        taskId,
        actor: ENGINE,
        type: 'github_auto_merge',
        payload: { merge: 'auto_merge' }
      });
      await applyOrThrow(
        pool,
        taskId,
        { type: 'ci_failed', headSha: 'abc', details: 'red' },
        ENGINE
      );
      return taskId;
    };
    const refused = await sentBack(41);
    await sentBack(42);
    const asked: number[] = [];
    const github = gitHubWith({
      cancelAutoMerge: async ({ pullRequest }) => {
        asked.push(pullRequest);
        if (pullRequest === 41) throw new Error('GitHub 502 on /graphql');
      }
    });
    expect(await cancelStaleAutoMerges(pool, github, seeded.projectId)).toEqual([
      { taskId: refused, error: 'GitHub 502 on /graphql' }
    ]);
    expect(asked.toSorted()).toEqual([41, 42]);
  });
});
