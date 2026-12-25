import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { NO_USAGE, type LearningDecision } from '@officina/core';
import { Pool } from 'pg';
import {
  claimLearningDecision,
  createTask,
  DECISION_LEASE,
  decideLearning,
  failLearningRewrite,
  finishRun,
  insertLearnings,
  listAcceptsToCheck,
  listLearnings,
  loadLearning,
  markAcceptAttempt,
  recordLeftAccept,
  releaseLearningDecision,
  requestLearningRewrite,
  rewriteLearningEdit,
  startLearningRewriteRun,
  startRun,
  type NewLearning,
  type NewRun
} from '../src';
import { resetAndSeed, type Seeded } from './seed';

const url = process.env.TEST_DATABASE_URL;

const EDIT: NewLearning['edit'] = { file: 'AGENTS.md', text: 'Update every live locale.' };
const REWRITTEN: NewLearning['edit'] = { file: 'AGENTS.md', text: 'Update each live locale.' };

const pullRequest = (prNumber: number) => ({
  prNumber,
  prUrl: `https://github.com/ViciApp/vici-app/pull/${prNumber}`
});

describe.skipIf(!url)('deciding and rewriting a learning', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;
  let run: NewRun;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    await pool.query('update projects set github_installation_id = 99 where id = $1', [
      seeded.projectId
    ]);
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Rename settings title',
      requesterId: seeded.ownerId
    });
    run = {
      taskId: task.id,
      stage: task.stage,
      role: 'learner',
      agentVersion: 1,
      runner: 'managed_agents'
    };
  });

  afterAll(async () => {
    await pool.end();
  });

  const endRun = (runId: string) =>
    finishRun(pool, runId, { status: 'succeeded', usage: NO_USAGE, result: {} });

  /** Learnings with these titles, all proposing the same edit. */
  const propose = async (...titles: string[]): Promise<string[]> => {
    const lookBack = await startRun(pool, run);
    if (!lookBack.ok) throw new Error(lookBack.error);
    await insertLearnings(pool, {
      projectId: seeded.projectId,
      taskId: run.taskId,
      runId: lookBack.runId,
      learnings: titles.map((title) => ({
        title,
        lesson: 'Copy changes cover every live locale.',
        evidence: 'Italian was missing in round one.',
        target: 'docs',
        edit: EDIT
      }))
    });
    await endRun(lookBack.runId);
    const learnings = await listLearnings(pool, seeded.projectId);
    return titles.flatMap((title) =>
      learnings.filter((learning) => learning.title === title).map((learning) => learning.id)
    );
  };

  const proposeOne = async (): Promise<string> => {
    const [id] = await propose('Update every live locale');
    if (!id) throw new Error('the learning was not proposed');
    return id;
  };

  const tryClaim = (id: string, decision: LearningDecision) =>
    claimLearningDecision(pool, seeded.projectId, id, { memberId: seeded.ownerId, decision });

  const claim = async (id: string, decision: LearningDecision): Promise<string> => {
    const held = await tryClaim(id, decision);
    if (!held) throw new Error('the decision was not claimed');
    return held;
  };

  /** Hands a learning back to the learner, as an accept that found its edit stale does. */
  const handBack = async (id: string) =>
    expect(await requestLearningRewrite(pool, id, await claim(id, 'accept'))).toBe(true);

  const learningOf = (id: string) => loadLearning(pool, seeded.projectId, id);

  /** An accept that stopped after it opened its pull request; returns its attempt. */
  const leaveAccept = async (id: string): Promise<string> => {
    const held = await claim(id, 'accept');
    await markAcceptAttempt(pool, { id, claim: held, memberId: seeded.ownerId });
    await releaseLearningDecision(pool, id, held);
    const left = (await listAcceptsToCheck(pool, seeded.projectId)).find((one) => one.id === id);
    if (!left) throw new Error('the accept left no mark');
    return left.attempt;
  };

  test('each rewrite asked for has its own tries, whatever an earlier one used', async () => {
    const id = await proposeOne();
    const startRewrite = () => startLearningRewriteRun(pool, run, id, 1);
    await handBack(id);
    const first = await startRewrite();
    if (!first.ok) throw new Error(first.error);
    await rewriteLearningEdit(pool, id, REWRITTEN);
    await endRun(first.runId);

    await handBack(id);
    expect((await startRewrite()).ok).toBe(true);
  });

  test('a learning rejected while its edit is rewritten keeps the edit people rejected', async () => {
    const id = await proposeOne();
    await handBack(id);
    const decided = await decideLearning(pool, {
      id,
      claim: await claim(id, 'reject'),
      status: 'rejected',
      memberId: seeded.ownerId,
      note: null
    });
    expect(decided).toBe(true);

    await rewriteLearningEdit(pool, id, REWRITTEN);
    expect(await learningOf(id)).toMatchObject({ status: 'rejected', text: EDIT.text });
  });

  test('an edit rewritten after its rewrite was given up is not stored', async () => {
    const id = await proposeOne();
    await handBack(id);
    await failLearningRewrite(pool, id);

    await rewriteLearningEdit(pool, id, REWRITTEN);
    expect(await learningOf(id)).toMatchObject({ rewrite: 'failed', text: EDIT.text });
  });

  test('an accept left unrecorded is not recorded while someone decides the learning', async () => {
    const id = await proposeOne();
    const attempt = await leaveAccept(id);
    const rejecting = await claim(id, 'reject');
    const recordLeft = () =>
      recordLeftAccept(pool, { id, attempt, status: 'accepted', ...pullRequest(7) });
    expect(await recordLeft()).toBe(false);

    await releaseLearningDecision(pool, id, rejecting);
    expect(await recordLeft()).toBe(true);
  });

  test('a left pull request that merged is recorded though another copy of its edit was accepted', async () => {
    const [left, copy] = await propose('Locales', 'Locales, again');
    if (!left || !copy) throw new Error('the learnings were not proposed');
    const attempt = await leaveAccept(left);
    await decideLearning(pool, {
      id: copy,
      claim: await claim(copy, 'accept'),
      status: 'accepted',
      memberId: seeded.ownerId,
      note: null,
      ...pullRequest(8)
    });
    const recordLeft = (status: 'accepted' | 'applied') =>
      recordLeftAccept(pool, { id: left, attempt, status, ...pullRequest(7) });

    expect(await recordLeft('accepted')).toBe(false);
    expect(await recordLeft('applied')).toBe(true);
    expect(await learningOf(left)).toMatchObject({ status: 'applied', prNumber: 7 });
  });

  test('a decision that lost its claim does not free the one that took over', async () => {
    const id = await proposeOne();
    const lost = await claim(id, 'accept');
    await pool.query(
      `update learnings set decision_claimed_at = now() - $2::interval - interval '1 minute'
       where id = $1`,
      [id, DECISION_LEASE]
    );
    await claim(id, 'reject');

    await releaseLearningDecision(pool, id, lost);
    expect(await tryClaim(id, 'accept')).toBeNull();
  });
});
