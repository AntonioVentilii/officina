import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { expectedHead } from '@officina/db';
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
  const TEMPLATE = 'docs/specs/template.md';

  /** The spec a sync wrote on, if any, for a branch at `headSha`, which changes both specs. */
  const syncAt = async (
    taskId: string,
    headSha: string,
    addedPaths: string[],
    changedPaths = [OLDER, OWN]
  ) => {
    const written: string[] = [];
    const github = gitHubWith({
      pushFacts: async () => ({
        headSha,
        changedPaths,
        addedPaths,
        diffLines: 3
      }),
      commitChanges: async () => ({ parents: ['abc'], paths: ['src/a.ts'] }),
      readFile: async () => ({ text: '# Spec\n\nStatus: Draft\n', sha: 'blob1' }),
      updateFile: async ({ path }) => {
        written.push(path);
        return { commitSha: 'status1', parentSha: headSha };
      }
    });
    const result = await syncSpecStatus(pool, github, {
      taskId,
      ref: { installationId: 99, repo: 'ViciApp/vici-app' },
      branch: 'officina/task-1',
      base: 'main',
      docs: { specDir: 'docs/specs', specTemplate: TEMPLATE },
      status: 'Implemented (#42)'
    });
    return { result, written };
  };

  /** The spec the status lands on for a branch that changes both specs and adds `addedPaths`. */
  const markedSpec = async (addedPaths: string[]) =>
    (await syncAt(await createTaskInMerging(pool, seeded), 'abc', addedPaths)).written;

  test('goes on the spec the branch adds, not on an older one it also edits', async () => {
    expect(await markedSpec([OWN])).toEqual([OWN]);
  });

  test('goes on the spec the branch edits when it adds none', async () => {
    expect(await markedSpec([])).toEqual([OLDER]);
  });

  test('never goes on the template specs are written from', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    const sync = (changedPaths: string[]) => syncAt(taskId, 'abc', [], changedPaths);
    expect(await sync([TEMPLATE])).toEqual({ result: 'no_spec', written: [] });
    expect((await sync([TEMPLATE, OWN])).written).toEqual([OWN]);
  });

  test('is still set once a head that moved the branch is taken in', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    expect(await syncAt(taskId, 'pushed1', [OWN])).toEqual({ result: 'moved', written: [] });

    await pool.query(`update tasks set head_sha = 'pushed1' where id = $1`, [taskId]);
    expect(await syncAt(taskId, 'pushed1', [OWN])).toEqual({ result: 'updated', written: [OWN] });
    expect(await expectedHead(pool, taskId)).toBe('status1');
  });
});
