import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { createTask } from '@officina/db';
import { createGitHubClient } from '@officina/github';
import { Pool } from 'pg';
import { applyOrThrow, resetAndSeed, type Seeded } from '../../../packages/db/test/seed';
import { passProject } from '../src/project-pass';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('project pass', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  /** A pool whose reads of the active tasks fail once a pass has collected its due steps. */
  const losingTheList = () => {
    const flaky = new Pool({ connectionString: url });
    const query = flaky.query.bind(flaky);
    let listed = 0;
    Object.defineProperty(flaky, 'query', {
      value: (...args: unknown[]) => {
        const lists = String(args[0]).startsWith('select id from tasks where project_id');
        // The first read opens the pass and the second collects the due steps.
        if (lists && ++listed > 2) return Promise.reject(new Error('connection lost'));
        return Reflect.apply(query, flaky, args);
      }
    });
    return flaky;
  };

  test('a pass that cannot list its active tasks again still returns the due steps', async () => {
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Settings',
      requesterId: seeded.ownerId
    });
    await applyOrThrow(pool, task.id, { type: 'submit_request' }, seeded.owner);
    await applyOrThrow(pool, task.id, { type: 'accept' }, seeded.owner);
    const logged: [string, unknown][] = [];
    const flaky = losingTheList();
    try {
      const due = await passProject(
        {
          pool: flaky,
          github: createGitHubClient({ appId: '1', privateKeyPem: 'none' }),
          publicUrl: 'https://officina.example',
          log: (message, details) => logged.push([message, details])
        },
        seeded.projectId
      );
      expect(due).toEqual([{ taskId: task.id, role: 'spec' }]);
    } finally {
      await flaky.end();
    }
    const details = { projectId: seeded.projectId, error: 'connection lost' };
    expect(logged).toEqual([
      ['pull request state catch-up failed', details],
      ['pull request catch-up failed', details],
      ['copilot review request failed', details]
    ]);
  });
});
