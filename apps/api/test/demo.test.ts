import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { migrate, resetDemoSchema } from '@officina/db';
import { Pool } from 'pg';
import { describeTask } from '../src/describe-task';
import { seedDemo } from '../src/dev/seed';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('the demo workshop', () => {
  const pool = new Pool({ connectionString: url });

  beforeAll(async () => {
    await resetDemoSchema(pool);
    const client = await pool.connect();
    try {
      await migrate(client);
    } finally {
      client.release();
    }
    await seedDemo(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  test('a build its reviewers approved reads as approved, with what they wrote', async () => {
    // The first task of the demo is done, so its build was reviewed.
    const shown = await describeTask(pool, { number: 1 });
    expect(shown).toContain('Reviews of build 1');
    for (const reviewer of ['Spec reviewer', 'Code reviewer'])
      expect(shown).toContain(`- ${reviewer} approved:\n    Matches the spec; checks pass.`);
  });
});
