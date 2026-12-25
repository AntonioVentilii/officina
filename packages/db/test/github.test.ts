import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { Pool } from 'pg';
import {
  appendTaskEvent,
  handedToGitHub,
  linkPullRequest,
  listStaleAutoMerges,
  loadBoardTask,
  recordBotComment,
  unhandledBotComments
} from '../src';
import { createTaskInMerging, resetAndSeed, type Seeded } from './seed';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('auto-merge trail', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  let pullRequest = 42;
  const trail = async (types: readonly string[]) => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, pullRequest++);
    for (const type of types)
      await appendTaskEvent(pool, { taskId, actor: { kind: 'engine' }, type, payload: {} });
    const { rows } = await pool.query<{ number: number }>(
      'select number from tasks where id = $1',
      [taskId]
    );
    const board = await loadBoardTask(pool, seeded.projectId, rows[0]!.number);
    return { taskId, engine: await handedToGitHub(pool, taskId), board: board?.autoMergeOn };
  };

  test('auto-merge is turned off until GitHub confirms, whoever turned it on', async () => {
    await pool.query('update projects set github_installation_id = 1');
    const asked = async (types: readonly string[], change = '') => {
      const { taskId } = await trail(types);
      if (change) await pool.query(`update tasks set ${change} where id = $1`, [taskId]);
      return (await listStaleAutoMerges(pool, seeded.projectId)).some(({ id }) => id === taskId);
    };
    expect(await asked(['github_auto_merge'])).toBe(false);
    expect(await asked(['github_auto_merge'], "stage = 'building'")).toBe(true);
    expect(await asked(['github_auto_merge'], "guards = '{secrets}'")).toBe(true);
    expect(await asked([], "stage = 'building', guards = '{secrets}'")).toBe(false);
    for (const type of ['merge_held', 'github_auto_merge_cancel_failed']) {
      expect(await asked([type])).toBe(true);
      expect(await asked([type, 'github_auto_merge_cancelled'])).toBe(false);
      // Officina turned it on after that, for a head that was verified.
      expect(await asked([type, 'github_auto_merge'])).toBe(false);
    }
  });

  test('the board and the engine agree on whether GitHub may merge on its own', async () => {
    const cases: [readonly string[], boolean][] = [
      [[], false],
      [['github_auto_merge'], true],
      [['github_auto_merge_failed'], true],
      [['github_auto_merge_failed', 'github_auto_merge_cancelled'], false],
      [['github_auto_merge', 'merge_held', 'github_auto_merge_cancelled'], false]
    ];
    for (const [types, expected] of cases)
      expect({ types, ...(await trail(types)) }).toMatchObject({
        types,
        engine: expected,
        board: expected
      });
  });
});

describe.skipIf(!url)('linking a pull request', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  const linked = async (taskId: string) => ({
    githubPr: (
      await pool.query<{ github_pr: number | null }>('select github_pr from tasks where id = $1', [
        taskId
      ])
    ).rows[0]?.github_pr,
    events: (
      await pool.query<{ payload: unknown }>(
        `select payload from task_events where task_id = $1 and type = 'pull_request_linked'
         order by id`,
        [taskId]
      )
    ).rows.map((row) => row.payload)
  });

  test('records each new link once', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    expect(await linked(taskId)).toEqual({ githubPr: 42, events: [{ pullRequest: 42 }] });

    await linkPullRequest(pool, taskId, 42);
    expect(await linked(taskId)).toEqual({ githubPr: 42, events: [{ pullRequest: 42 }] });

    await linkPullRequest(pool, taskId, 43);
    expect(await linked(taskId)).toEqual({
      githubPr: 43,
      events: [{ pullRequest: 42 }, { pullRequest: 43 }]
    });
  });
});

describe.skipIf(!url)('bot comments', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  test('an edit delivered after a newer one never replaces the text GitHub has now', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    const edit = (body: string, updatedAt: string) =>
      recordBotComment(pool, taskId, { commentId: 31, by: 'claude[bot]', body, updatedAt });
    await edit('Final: one finding.', '2026-11-14T10:05:00Z');
    await edit('Claude is working...', '2026-11-14T10:00:00Z');

    expect(await unhandledBotComments(pool, taskId, 0)).toEqual([
      { commentId: 31, by: 'claude[bot]', body: 'Final: one finding.' }
    ]);
  });
});
