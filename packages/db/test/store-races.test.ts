import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { ENGINE, parseProjectConfig, type Command } from '@officina/core';
import { Pool, type PoolClient } from 'pg';
import { CONFIG_YAML } from '../../core/test/fixtures';
import {
  applyCommand,
  applyCommandIn,
  insertOnboardingTask,
  inTransaction,
  issueConnectorTokens,
  listChecks,
  lockConnectorGrant,
  recordCheck,
  registerConnectorClient,
  rotateConnectorRefreshToken,
  setTaskLinks
} from '../src';
import { backendPid, untilWaitingOn } from './locks';
import { createReadyTask, createTaskInVerifying, resetAndSeed, type Seeded } from './seed';

const url = process.env.TEST_DATABASE_URL;

const DISPATCH: Command = {
  type: 'dispatch',
  assignee: { kind: 'agent', role: 'builder' },
  openInLane: 0
};

interface Links {
  readonly parentId?: string;
  readonly after?: readonly string[];
}

describe.skipIf(!url)('two writers at the same moment', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  /**
   * Runs `second` while the transaction of `first` is open. `first` goes on to `last` and commits
   * once `second` waits on it, or has ended without waiting, which its result then shows.
   */
  const race = async <T>(input: {
    first: (client: PoolClient) => Promise<unknown>;
    second: () => Promise<T>;
    last?: (client: PoolClient) => Promise<unknown>;
  }): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await input.first(client);
      let finished = false;
      const second = input.second().finally(() => (finished = true));
      await untilWaitingOn(pool, await backendPid(client), () => finished);
      await input.last?.(client);
      await client.query('commit');
      return await second;
    } finally {
      // Closed, not handed back: a test that fails half way must leave no transaction open.
      client.release(true);
    }
  };

  const linkIn = (client: PoolClient, taskId: string, links: Links) =>
    setTaskLinks(client, {
      projectId: seeded.projectId,
      taskId,
      parentId: links.parentId ?? null,
      after: links.after ?? [],
      actor: seeded.owner
    });

  const link = (taskId: string, links: Links) =>
    inTransaction(pool, (client) => linkIn(client, taskId, links));

  test('of two sub-tasks that change the same file, only the first to start is built', async () => {
    const parent = await createReadyTask(pool, seeded, 'Settings', ['src/settings.ts']);
    const dispatched = await createReadyTask(pool, seeded, 'Title', ['src/title.ts']);
    const claimed = await createReadyTask(pool, seeded, 'Copy', ['src/title.ts']);
    for (const task of [dispatched, claimed]) await link(task.id, { parentId: parent.id });

    expect(
      await race({
        first: (client) =>
          applyCommandIn(client, { taskId: dispatched.id, command: DISPATCH, actor: ENGINE }),
        second: () =>
          applyCommand(pool, {
            taskId: claimed.id,
            command: { type: 'claim' },
            actor: seeded.owner
          })
      })
    ).toEqual({ ok: false, error: 'awaiting_tasks' });
  });

  test('a build dispatched while the onboarding task is being opened waits for that task', async () => {
    const task = await createReadyTask(pool, seeded, 'Title', ['src/title.ts']);
    const parsed = parseProjectConfig(Bun.YAML.parse(CONFIG_YAML));
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));

    expect(
      await race({
        first: (client) =>
          insertOnboardingTask(client, {
            projectId: seeded.projectId,
            requesterId: seeded.ownerId,
            title: 'Write the agent docs',
            spec: '# Agent docs',
            paths: ['AGENTS.md'],
            config: parsed.config
          }),
        second: () => applyCommand(pool, { taskId: task.id, command: DISPATCH, actor: ENGINE })
      })
    ).toEqual({ ok: false, error: 'awaiting_onboarding' });
  });

  test('two links set at once never close a cycle', async () => {
    const [title, copy, icon, page] = [
      await createReadyTask(pool, seeded, 'Title', ['src/title.ts']),
      await createReadyTask(pool, seeded, 'Copy', ['src/copy.ts']),
      await createReadyTask(pool, seeded, 'Icon', ['src/icon.ts']),
      await createReadyTask(pool, seeded, 'Page', ['src/page.ts'])
    ];
    await link(copy.id, { after: [icon.id] });
    await link(page.id, { after: [title.id] });

    // The two links share no task, so no row lock keeps them apart.
    expect(
      await race({
        first: (client) => linkIn(client, title.id, { after: [copy.id] }),
        second: () => link(icon.id, { after: [page.id] })
      })
    ).toEqual({ changed: false, problem: 'cycle' });
  });

  test('a refresh that meets a revoke in flight waits for it and gets no tokens', async () => {
    const app = await registerConnectorClient(pool, { name: 'Claude', redirectUris: [] });
    if (!app) throw new Error('the app was not registered');
    const grantId = randomUUID();
    const ttl = { accessTtlMs: 60_000, refreshTtlMs: 60_000 };
    const { refreshToken } = await issueConnectorTokens(pool, {
      clientId: app.id,
      memberId: seeded.ownerId,
      resource: 'https://officina.example/mcp',
      grantId,
      ...ttl
    });

    // The revoke holds the grant and has not deleted yet, so no token's row is locked.
    expect(
      await race({
        first: (client) => lockConnectorGrant(client, grantId),
        second: () => rotateConnectorRefreshToken(pool, refreshToken, { clientId: app.id, ...ttl }),
        last: (client) =>
          client.query('delete from connector_tokens where grant_id = $1', [grantId])
      })
    ).toBeNull();
  });

  test('a check sent while the result is being approved is left out', async () => {
    const taskId = await createTaskInVerifying(pool, seeded);
    expect(
      await race({
        first: (client) =>
          applyCommandIn(client, { taskId, command: { type: 'approve' }, actor: seeded.owner }),
        second: () =>
          recordCheck(pool, {
            taskId,
            headSha: 'abc',
            item: 0,
            outcome: 'ok',
            evidence: 'Opened it.',
            memberId: seeded.ownerId,
            channel: 'board'
          })
      })
    ).toBe('moved');
    expect(await listChecks(pool, taskId, 'abc')).toEqual([]);
  });
});
