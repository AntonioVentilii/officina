import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { createTask } from '@officina/db';
import { createGitHubClient } from '@officina/github';
import { Pool } from 'pg';
import { applyOrThrow, resetAndSeed, type Seeded } from '../../../packages/db/test/seed';
import { passProject } from '../src/project-pass';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('the checklists of a project pass', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  test('a pass that cannot read the closed ones logs it and still returns the due steps', async () => {
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Settings',
      requesterId: seeded.ownerId
    });
    await applyOrThrow(pool, task.id, { type: 'submit_request' }, seeded.owner);
    await applyOrThrow(pool, task.id, { type: 'accept' }, seeded.owner);
    const flaky = new Pool({ connectionString: url });
    const query = flaky.query.bind(flaky);
    Object.defineProperty(flaky, 'query', {
      value: (...args: unknown[]) =>
        String(args[0]).includes('join checklist_comments')
          ? Promise.reject(new Error('connection lost'))
          : Reflect.apply(query, flaky, args)
    });
    const logged: [string, unknown][] = [];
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
    expect(logged).toEqual([
      ['checklist comment update failed', { projectId: seeded.projectId, error: 'connection lost' }]
    ]);
  });
});
