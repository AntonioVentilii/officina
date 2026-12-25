import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { ENGINE } from '@officina/core';
import { Pool } from 'pg';
import {
  answeredOverviewLast,
  appendTaskEvent,
  claimHandIn,
  feedbackSinceLastPush,
  HAND_IN_LEASE,
  releaseHandIn
} from '../src';
import { createTaskInReviewing, resetAndSeed, type Seeded } from './seed';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('build rounds', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;
  let taskId: string;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    taskId = await createTaskInReviewing(pool, seeded);
  });

  afterAll(async () => {
    await pool.end();
  });

  const record = (type: string, payload: object) =>
    appendTaskEvent(pool, { taskId, actor: ENGINE, type, payload });

  /** A bot's review sent back to the builder. */
  const botReview = (overviewOnly: boolean) =>
    record('review_recorded', {
      reviewer: 'github',
      verdict: 'changes',
      notes: 'The title is wrong.',
      by: 'copilot',
      overviewOnly
    });

  test('a round finished unchanged has answered its feedback, so the next one starts without it', async () => {
    await botReview(false);
    expect(await feedbackSinceLastPush(pool, taskId)).toEqual(['The title is wrong.']);

    await record('build_unchanged', { headSha: 'abc' });
    expect(await feedbackSinceLastPush(pool, taskId)).toEqual([]);
  });

  test('of the limits a build met, only the files no page lists are for the builder to address', async () => {
    await record('guardrail_tripped', { guardrail: 'diff_too_large', details: '600 lines' });
    await record('guardrail_tripped', { guardrail: 'spend_limit', details: '$20.10 spent' });
    await record('guardrail_tripped', { guardrail: 'unlisted_files', details: 'docs/new.md' });
    expect(await feedbackSinceLastPush(pool, taskId)).toEqual(['docs/new.md']);
  });

  test("a bot's overview is answered already only when its last review was an overview too", async () => {
    await botReview(true);
    expect(await answeredOverviewLast(pool, taskId, 'copilot')).toBe(true);

    await botReview(false);
    expect(await answeredOverviewLast(pool, taskId, 'copilot')).toBe(false);
  });

  test('a hand-in that lost its claim does not free the one that took over', async () => {
    const claim = () => claimHandIn(pool, taskId, seeded.ownerId);
    const lost = await claim();
    if (!lost) throw new Error('the hand-in was not claimed');
    await pool.query(
      `update tasks set hand_in_claimed_at = now() - $2::interval - interval '1 minute'
       where id = $1`,
      [taskId, HAND_IN_LEASE]
    );
    expect(await claim()).not.toBeNull();

    await releaseHandIn(pool, taskId, lost);
    expect(await claim()).toBeNull();
  });
});
