import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { Pool } from 'pg';
import { NO_USAGE, type Command } from '@officina/core';
import {
  addComment,
  answersToBuild,
  appendTaskEvent,
  applyCommand,
  createTask,
  feedbackSinceLastPush,
  finishRun,
  runWasPaused,
  startRun,
  tasksBuildingSince,
  type NewRun
} from '../src';
import { backendPid, untilWaitingOn } from './locks';
import {
  applyOrThrow,
  createTaskInVerifying,
  createTaskWithSplit,
  resetAndSeed,
  type Seeded
} from './seed';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('starting a run', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;
  let run: NewRun;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Rename settings title',
      requesterId: seeded.ownerId
    });
    run = {
      taskId: task.id,
      stage: 'request',
      role: 'interviewer',
      agentVersion: 1,
      runner: 'managed_agents'
    };
  });

  afterAll(async () => {
    await pool.end();
  });

  const runsOf = async (taskId: string) =>
    (await pool.query<{ status: string }>('select status from runs where task_id = $1', [taskId]))
      .rows;

  test('a paused task gets no run', async () => {
    await applyCommand(pool, {
      taskId: run.taskId,
      command: { type: 'pause' },
      actor: seeded.owner
    });
    expect(await startRun(pool, run)).toEqual({ ok: false, error: 'paused' });
    expect(await runsOf(run.taskId)).toEqual([]);
  });

  test('a claim that commits before the pause is marked by the pause, so its result never applies', async () => {
    const claiming = await pool.connect();
    await claiming.query('begin');
    const claim = await startRun(claiming, run);
    if (!claim.ok) throw new Error('claim failed');

    const pause = applyCommand(pool, {
      taskId: run.taskId,
      command: { type: 'pause' },
      actor: seeded.owner
    });
    await untilWaitingOn(pool, await backendPid(claiming));
    await claiming.query('commit');
    claiming.release();

    expect((await pause).ok).toBe(true);
    const reading = await pool.connect();
    try {
      expect(await runWasPaused(reading, claim.runId)).toBe(true);
    } finally {
      reading.release();
    }
  });

  test('a claim that read an open task gets no run once it is paused and then cancelled', async () => {
    const commands: Command[] = [{ type: 'pause' }, { type: 'cancel', reason: 'Not needed.' }];
    for (const command of commands) {
      const result = await applyCommand(pool, { taskId: run.taskId, command, actor: seeded.owner });
      expect(result.ok).toBe(true);
    }
    expect(await startRun(pool, run)).toEqual({ ok: false, error: 'paused' });
    expect(await runsOf(run.taskId)).toEqual([]);
  });

  test('a closed task left paused still gets its run, since nothing can resume it', async () => {
    await pool.query("update tasks set stage = 'done', paused = true where id = $1", [run.taskId]);
    const claim = await startRun(pool, { ...run, stage: 'done', role: 'learner' });
    expect(claim.ok).toBe(true);
    expect(await runsOf(run.taskId)).toEqual([{ status: 'running' }]);
  });
});

describe.skipIf(!url)('what a build round has to address', () => {
  const pool = new Pool({ connectionString: url });

  afterAll(async () => {
    await pool.end();
  });

  test('changes asked of the plan stay with the plan, those asked of the result reach the builder', async () => {
    const seeded = await resetAndSeed(pool);
    const taskId = await createTaskWithSplit(pool, seeded);
    await applyOrThrow(
      pool,
      taskId,
      { type: 'request_changes', note: 'Three sub-tasks, not two.' },
      seeded.owner
    );
    expect(await feedbackSinceLastPush(pool, taskId)).toEqual([]);

    const built = await createTaskInVerifying(pool, seeded);
    await applyOrThrow(
      pool,
      built,
      { type: 'request_changes', note: 'The button is too small.' },
      seeded.owner
    );
    expect(await feedbackSinceLastPush(pool, built)).toEqual(['The button is too small.']);
  });

  test('an answer to one part of a handoff comes with its question, from the thread', async () => {
    const seeded = await resetAndSeed(pool);
    const taskId = await createTaskInVerifying(pool, seeded);
    const from = { taskId, actor: seeded.owner };
    const asked = { question: 'The key and the wording.', askedOf: { role: 'owner' } };
    await appendTaskEvent(pool, { ...from, type: 'blocked', payload: { blocked: asked } });
    await addComment(pool, taskId, seeded.owner, 'An unrelated remark.');
    const client = await pool.connect();
    try {
      await client.query('begin');
      const payload = { needs: ['decision'], memberId: seeded.ownerId };
      await appendTaskEvent(client, { ...from, type: 'question_part_answered', payload });
      await addComment(client, taskId, seeded.owner, 'Say Preferences.');
      await client.query('commit');
    } finally {
      client.release();
    }
    await appendTaskEvent(pool, { ...from, type: 'unblocked', payload: { answer: 'Key set.' } });
    expect(await answersToBuild(pool, taskId, 'last_build')).toEqual([
      { question: asked.question, answer: 'Say Preferences.' },
      { question: asked.question, answer: 'Key set.' }
    ]);
  });

  test("the interview's answers are none of the build's, when the plan is sent back before any approval", async () => {
    const seeded = await resetAndSeed(pool);
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Settings',
      requesterId: seeded.ownerId
    });
    const blocked = { question: 'Which page?', askedOf: { role: 'owner' } };
    const interviewer = { kind: 'agent', role: 'interviewer', version: 1 } as const;
    for (const [actor, type, payload] of [
      [interviewer, 'blocked', { blocked }],
      [seeded.owner, 'unblocked', { answer: 'Settings.' }],
      [seeded.owner, 'stage_changed', { from: 'spec_review', to: 'speccing' }]
    ] as const)
      await appendTaskEvent(pool, { taskId: task.id, actor, type, payload });
    expect(await answersToBuild(pool, task.id, 'plan')).toEqual([]);
  });

  test('a task reads its own answers alone, however far back it asks for them', async () => {
    const seeded = await resetAndSeed(pool);
    const taskId = await createTaskInVerifying(pool, seeded);
    const other = await createTaskInVerifying(pool, seeded);
    const answered = async (id: string, question: string, answer: string) => {
      const blocked = { question, askedOf: { role: 'owner' } };
      const from = { taskId: id, actor: seeded.owner };
      await appendTaskEvent(pool, { ...from, type: 'blocked', payload: { blocked } });
      await appendTaskEvent(pool, { ...from, type: 'unblocked', payload: { answer } });
    };
    await answered(taskId, 'Which title?', 'Preferences.');
    await answered(other, 'Which colour?', 'Blue.');
    for (const since of ['plan', 'last_build'] as const)
      expect(await answersToBuild(pool, taskId, since)).toEqual([
        { question: 'Which title?', answer: 'Preferences.' }
      ]);
  });
});

describe.skipIf(!url)('builds still running', () => {
  const pool = new Pool({ connectionString: url });

  afterAll(async () => {
    await pool.end();
  });

  test('names the tasks with a build still running, or one that ended after a given time', async () => {
    const seeded = await resetAndSeed(pool);
    const open = (title: string) =>
      createTask(pool, { projectId: seeded.projectId, title, requesterId: seeded.ownerId });
    const [{ task: built }, { task: interviewed }] = [await open('Built'), await open('Asked')];
    const start = async (taskId: string, role: NewRun['role']) => {
      const claim = await startRun(pool, {
        taskId,
        stage: 'request',
        role,
        agentVersion: 1,
        runner: 'managed_agents'
      });
      if (!claim.ok) throw new Error('claim failed');
      return claim.runId;
    };
    const before = new Date(Date.now() - 60_000);
    const build = await start(built.id, 'builder');
    await start(interviewed.id, 'interviewer');

    expect(await tasksBuildingSince(pool, seeded.projectId, new Date())).toEqual([1]);
    await finishRun(pool, build, { status: 'succeeded', usage: NO_USAGE, result: {} });
    expect(await tasksBuildingSince(pool, seeded.projectId, new Date(Date.now() + 60_000))).toEqual(
      []
    );
    expect(await tasksBuildingSince(pool, seeded.projectId, before)).toEqual([1]);
  });
});
