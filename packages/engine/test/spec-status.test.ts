import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { Pool } from 'pg';
import { createTaskInMerging, resetAndSeed, type Seeded } from '../../db/test/seed';
import { syncSpecStatus } from '../src';
import { gitHubWith } from './fake-github';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('the spec status on a task branch', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  const OLDER = 'docs/specs/0001-older.md';
  const OWN = 'docs/specs/0002-own.md';

  /** The spec the status lands on for a branch that changes both specs and adds `addedPaths`. */
  const markedSpec = async (addedPaths: string[]) => {
    const written: string[] = [];
    const github = gitHubWith({
      pushFacts: async () => ({
        headSha: 'abc',
        changedPaths: [OLDER, OWN],
        addedPaths,
        diffLines: 3
      }),
      readFile: async () => ({ text: '# Spec\n\nStatus: Draft\n', sha: 'blob1' }),
      updateFile: async ({ path }) => {
        written.push(path);
        return { commitSha: 'status1', parentSha: 'abc' };
      }
    });
    await syncSpecStatus(pool, github, {
      taskId: await createTaskInMerging(pool, seeded),
      ref: { installationId: 99, repo: 'ViciApp/vici-app' },
      branch: 'officina/task-1',
      base: 'main',
      specDir: 'docs/specs',
      status: 'Implemented (#42)'
    });
    return written;
  };

  test('goes on the spec the branch adds, not on an older one it also edits', async () => {
    expect(await markedSpec([OWN])).toEqual([OWN]);
  });

  test('goes on the spec the branch edits when it adds none', async () => {
    expect(await markedSpec([])).toEqual([OLDER]);
  });
});
