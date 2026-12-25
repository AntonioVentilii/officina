import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { taskSpendCents } from '@officina/db';
import { Pool } from 'pg';
import { createReadyTask, resetAndSeed, type Seeded } from '../../db/test/seed';
import { FAKE_USAGE } from '../../runner/test/fake-port';
import { readUnreadCosts } from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('the cost of a run that ended without one', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  test('is read again and counts in the budget of its task, once the session has settled', async () => {
    const { id: taskId } = await createReadyTask(pool, seeded, 'Copy', ['src/a.ts']);
    const ended = (session: string | null, ago: string, cents: number | null = null) =>
      pool.query(
        `insert into runs (task_id, stage, runner, agent_role, agent_version, status, external_id,
                           list_cost_cents, created_at, finished_at)
         values ($1, 'building', 'managed_agents', 'builder', 1, 'failed', $2, $3,
                 now() - interval '3 hours', now() - $4::interval)`,
        [taskId, session, cents, ago]
      );
    await ended('sesn_unread', '5 minutes');
    await ended('sesn_silent', '4 minutes');
    await ended('sesn_read', '3 minutes', 100);
    await ended('sesn_just_ended', '1 second');
    await ended('sesn_old', '2 hours');
    await ended(null, '5 minutes');

    const asked: string[] = [];
    const agents = {
      sessionUsage: async (sessionId: string) => {
        asked.push(sessionId);
        if (sessionId === 'sesn_silent') throw new Error('overloaded');
        return FAKE_USAGE;
      }
    };
    expect(await readUnreadCosts(pool, agents)).toBe(1);
    expect(asked).toEqual(['sesn_unread', 'sesn_silent']);
    expect(await taskSpendCents(pool, taskId)).toBe(100 + FAKE_USAGE.costCents!);

    asked.length = 0;
    await readUnreadCosts(pool, agents);
    expect(asked).toEqual(['sesn_silent']);
  });
});
