import { afterAll, describe, expect, test } from 'bun:test';
import { Pool } from 'pg';
import { upsertProject } from '../src';
import { resetAndSeed } from './seed';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('registering a project', () => {
  const pool = new Pool({ connectionString: url });

  afterAll(async () => {
    await pool.end();
  });

  test('a repository named in another letter case is the project it already has', async () => {
    const { projectId } = await resetAndSeed(pool);
    const { rows } = await pool.query<{ workspace_id: string; github_repo: string }>(
      'select workspace_id, github_repo from projects where id = $1',
      [projectId]
    );
    const again = await upsertProject(pool, {
      workspaceId: rows[0]!.workspace_id,
      name: 'renamed',
      repo: rows[0]!.github_repo.toUpperCase(),
      installationId: 99,
      defaultBranch: 'main',
      config: {}
    });
    expect(again).toBe(projectId);
    expect((await pool.query('select name, github_repo from projects')).rows).toEqual([
      { name: 'renamed', github_repo: rows[0]!.github_repo }
    ]);
  });
});
