import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { expectedHead } from '@officina/db';
import { Pool } from 'pg';
import { createTaskInMerging, resetAndSeed } from '../../db/test/seed';
import { recordOwnStatusCommit } from '../src/spec-status';
import { gitHubWith } from './fake-github';

const url = process.env.TEST_DATABASE_URL;
const SPEC = 'docs/specs/title.md';
const BEFORE = '# Title\n\nStatus: In progress (#42)\n';
const AFTER = '# Title\n\nStatus: Implemented (#42)\n';

/** A commit on the task branch as GitHub tells it, by default Officina's own on top of `abc`. */
const commit = (
  told: { parents?: string[]; paths?: string[]; before?: string | null; after?: string | null } = {}
) => {
  const { parents = ['abc'], paths = [SPEC], before = BEFORE, after = AFTER } = told;
  return gitHubWith({
    commitChanges: async () => ({ parents, paths }),
    readFile: async ({ branch }) => {
      const text = branch === 'abc' ? before : after;
      return text === null ? null : { text, sha: 'blob1' };
    }
  });
};

describe.skipIf(!url)("a commit is taken for Officina's own only when it is one", () => {
  const pool = new Pool({ connectionString: url });
  let taskId = '';

  beforeEach(async () => {
    taskId = await createTaskInMerging(pool, await resetAndSeed(pool));
  });

  afterAll(async () => {
    await pool.end();
  });

  const taken = (github: ReturnType<typeof commit>) =>
    recordOwnStatusCommit(pool, github, {
      taskId,
      ref: { installationId: 99, repo: 'ViciApp/vici-app' },
      status: 'Implemented (#42)',
      head: 'status1',
      expected: 'abc',
      path: SPEC
    });

  test('it sets the status on the expected head and nothing else', async () => {
    expect(await taken(commit())).toBe(true);
    expect(await expectedHead(pool, taskId)).toBe('status1');
  });

  test.each([
    ['on top of another commit', { parents: ['other'] }],
    ['a merge', { parents: ['abc', 'other'] }],
    ['on another file', { paths: ['src/app.ts'] }],
    ['on the spec and another file', { paths: [SPEC, 'src/app.ts'] }],
    ['that changes the spec too', { after: AFTER.replace('# Title', '# Another title') }],
    ['with another status', { after: BEFORE.replace('In progress (#42)', 'Draft') }],
    ['that changes nothing', { before: AFTER }],
    ['that adds the spec', { before: null }],
    ['that removes the spec', { after: null }]
  ] as const)('one %s is not', async (_what, told) => {
    expect(await taken(commit(told as Parameters<typeof commit>[0]))).toBe(false);
    expect(await expectedHead(pool, taskId)).toBe('abc');
  });
});
