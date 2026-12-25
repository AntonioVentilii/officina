import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { linkPullRequest, loadTask } from '@officina/db';
import { Pool } from 'pg';
import { applyOrThrow, createTaskInMerging, resetAndSeed, type Seeded } from '../../db/test/seed';
import { adoptOutsidePushes } from '../src';
import { keepHeldChecks, sendBackRedChecks } from '../src/head-checks';
import { gitHubWith } from './fake-github';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('checks already red on a head just taken in', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    await pool.query('update projects set github_installation_id = 99 where id = $1', [
      seeded.projectId
    ]);
  });

  afterAll(async () => {
    await pool.end();
  });

  /** A pull request whose head is `new1`; each read of its checks takes the next of `reads`. */
  const github = (options: { reads: (string[] | Error)[]; sameChange?: boolean }) => {
    const read: string[] = [];
    const reads = [...options.reads];
    const port = gitHubWith({
      pullRequest: async () => ({
        node_id: 'PR_1',
        state: 'open',
        merged: false,
        merged_by: null,
        merged_at: null,
        head: { sha: 'new1' }
      }),
      pushFacts: async () => ({
        headSha: 'new1',
        changedPaths: ['src/a.ts'],
        addedPaths: [],
        diffLines: 3
      }),
      readFile: async () => null,
      changeOf: async ({ head }) => (options.sameChange ? 'same' : head),
      cancelAutoMerge: async () => {},
      failedChecks: async ({ sha }) => {
        read.push(sha);
        const next = reads.shift() ?? [];
        if (next instanceof Error) throw next;
        return next;
      }
    });
    return { port, read };
  };

  const merging = async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    return taskId;
  };
  const stageOf = async (taskId: string) => (await loadTask(pool, taskId))?.task.stage;
  const outage = new Error('GitHub 502 on /check-suites');

  test('are read again on the next pass when GitHub does not answer, for a push from outside', async () => {
    const taskId = await merging();
    const { port } = github({ reads: [outage, ['CI: failure']] });
    expect(await adoptOutsidePushes(pool, port, [taskId])).toEqual([
      { taskId, error: outage.message }
    ]);
    expect(await stageOf(taskId)).toBe('reviewing');
    expect(await adoptOutsidePushes(pool, port, [taskId])).toEqual([]);
    expect(await stageOf(taskId)).toBe('building');
  });

  test('are read again on the next pass when GitHub does not answer, for a head carried', async () => {
    const taskId = await merging();
    const { port } = github({ reads: [outage, ['CI: failure']], sameChange: true });
    await adoptOutsidePushes(pool, port, [taskId]);
    expect(await stageOf(taskId)).toBe('merging');
    await adoptOutsidePushes(pool, port, [taskId]);
    expect(await stageOf(taskId)).toBe('building');
  });

  test('are not read on the next pass once whoever else asked got the answer', async () => {
    const taskId = await merging();
    const { port, read } = github({ reads: [outage] });
    await adoptOutsidePushes(pool, port, [taskId]);
    const task = (await loadTask(pool, taskId))!.task;
    const ref = { installationId: 99, repo: 'ViciApp/vici-app' };
    await sendBackRedChecks(pool, port, { taskId, ref, branch: 'officina/task-1' }, task);
    await adoptOutsidePushes(pool, port, [taskId]);
    expect(read).toEqual(['new1', 'new1']);
  });

  test('are read until GitHub answers, then never again', async () => {
    const taskId = await merging();
    const { port, read } = github({ reads: [outage, outage] });
    for (let pass = 0; pass < 5; pass++) await adoptOutsidePushes(pool, port, [taskId]);
    expect(read).toEqual(['new1', 'new1', 'new1']);
    expect(await stageOf(taskId)).toBe('reviewing');
    const { rows } = await pool.query<{ type: string }>(
      `select type from task_events where task_id = $1 and type like 'checks_%' order by id`,
      [taskId]
    );
    expect(rows.map((row) => row.type)).toEqual(['checks_unread', 'checks_read']);
  });

  test('are read again after the hold when the task was paused as they were read', async () => {
    const taskId = await merging();
    const { port } = github({ reads: [['CI: failure']] });
    const pausing: typeof port = {
      ...port,
      failedChecks: async () => {
        await applyOrThrow(pool, taskId, { type: 'pause' }, seeded.owner);
        return ['CI: failure'];
      }
    };
    await adoptOutsidePushes(pool, pausing, [taskId]);
    await applyOrThrow(pool, taskId, { type: 'resume' }, seeded.owner);
    expect(await stageOf(taskId)).toBe('reviewing');

    await adoptOutsidePushes(pool, port, [taskId]);
    expect(await stageOf(taskId)).toBe('building');
  });

  test('are not read once the pull request was merged while the task was paused', async () => {
    const taskId = await merging();
    const { port } = github({ reads: [['CI: failure']] });
    await applyOrThrow(pool, taskId, { type: 'pause' }, seeded.owner);
    await keepHeldChecks(pool, taskId, 'abc', { ok: false, error: 'paused' });
    await applyOrThrow(pool, taskId, { type: 'resume' }, seeded.owner);
    const now = (state: string): typeof port => ({
      ...port,
      pullRequest: async (ref) => ({
        ...(await port.pullRequest(ref)),
        state,
        head: { sha: 'abc' }
      })
    });
    await adoptOutsidePushes(pool, now('closed'), [taskId]);
    expect(await stageOf(taskId)).toBe('merging');
    await adoptOutsidePushes(pool, now('open'), [taskId]);
    expect(await stageOf(taskId)).toBe('building');
  });

  test('do not count on a head carried once its pull request was merged', async () => {
    const taskId = await merging();
    const { port, read } = github({ reads: [['CI: failure']], sameChange: true });
    const merged: typeof port = {
      ...port,
      pullRequest: async (ref) => ({ ...(await port.pullRequest(ref)), state: 'closed' })
    };
    await adoptOutsidePushes(pool, merged, [taskId]);
    expect(read).toEqual([]);
    expect(await stageOf(taskId)).toBe('merging');
  });

  test('of a commit that an update of the branch replaced say nothing any more', async () => {
    const taskId = await merging();
    await applyOrThrow(pool, taskId, { type: 'pause' }, seeded.owner);
    await keepHeldChecks(pool, taskId, 'abc', { ok: false, error: 'paused' });
    await applyOrThrow(pool, taskId, { type: 'resume' }, seeded.owner);
    // The update is green, and what is read after it would be the old commit.
    const { port, read } = github({ reads: [[], ['CI: failure']], sameChange: true });
    await adoptOutsidePushes(pool, port, [taskId]);
    await adoptOutsidePushes(pool, port, [taskId]);
    expect(read).toEqual(['new1']);
    expect(await stageOf(taskId)).toBe('merging');
  });
});
