import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { linkPullRequest, recordRunRefs, saveAgentVersion, startRun } from '@officina/db';
import { createGitHubClient } from '@officina/github';
import { PINNED_RESOLVER, RUNNER, RUNNER_ROLES } from '@officina/runner';
import { Pool } from 'pg';
import {
  createDoneTaskWithLearningPullRequest,
  createTaskInMerging,
  createTaskInReviewing,
  recordChooserChecklist,
  resetAndSeed,
  type Seeded
} from '../../../packages/db/test/seed';
import { createFakePort } from '../../../packages/runner/test/fake-port';
import { startEngine } from '../src/engine';

const url = process.env.TEST_DATABASE_URL;
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

describe.skipIf(!url)('engine', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    await pool.query(
      "update projects set github_installation_id = 99, agent_environment_id = 'env_1'"
    );
    for (const role of RUNNER_ROLES)
      await saveAgentVersion(pool, {
        role,
        externalAgentId: `agent_${role}`,
        version: 1,
        definitionHash: 'h'
      });
  });

  afterAll(async () => {
    await pool.end();
  });

  /**
   * Starts the engine with a GitHub that is down, waits for its first pass and the steps it started,
   * and returns what happened, in order: log lines, GitHub calls and what was sent to a session.
   */
  const firstPass = async () => {
    const seen: string[] = [];
    const down = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const { pathname } = new URL(input.toString());
        if (pathname.endsWith('/access_tokens'))
          return Response.json({ token: 'ghs_1', expires_at: '2999-01-01T00:00:00Z' });
        seen.push(`github ${init?.method ?? 'GET'} ${pathname}`);
        return new Response('down', { status: 502 });
      },
      { preconnect: () => {} }
    );
    const { scheduler } = await startEngine({
      pool,
      github: createGitHubClient({ appId: '1', privateKeyPem, fetch: down }),
      agents: {
        ...createFakePort(() => []),
        send: async (sessionId, events) => {
          seen.push(`session ${sessionId} ${events.map((event) => event.type).join(',')}`);
        }
      },
      models: PINNED_RESOLVER,
      intervalMs: 600_000,
      publicUrl: 'https://officina.example',
      log: (message) => seen.push(message)
    });
    const deadline = Date.now() + 20_000;
    while (scheduler.passes() < 1 || scheduler.inFlight()) {
      if (Date.now() > deadline) throw new Error(`the first pass did not end: ${seen.join('; ')}`);
      await Bun.sleep(5);
    }
    await scheduler.stop();
    return seen;
  };

  const runOn = async (taskId: string, stage: string, role: string) => {
    const run = await startRun(pool, { taskId, stage, role, agentVersion: 1, runner: RUNNER });
    if (!run.ok) throw new Error('the run did not start');
    await pool.query('update runs set external_id = $2 where id = $1', [run.runId, 'sesn_old']);
    return run.runId;
  };

  test('a run left by the last process is failed and its session stopped before its refs are read', async () => {
    const taskId = await createTaskInReviewing(pool, seeded);
    const runId = await runOn(taskId, 'building', 'builder');
    await recordRunRefs(pool, runId, { refs: { branches: {}, tags: {} }, since: new Date() });

    const seen = await firstPass();
    const [failed, stopped, read] = [
      seen.indexOf('orphaned run failed'),
      seen.indexOf('session sesn_old user.interrupt'),
      seen.findIndex((event) => event.startsWith('github GET /repos/'))
    ];
    expect(failed).toBe(0);
    expect(stopped).toBe(1);
    expect(read).toBeGreaterThan(1);
  });

  test('a pass runs its steps in order, logs each that fails, and still starts what is due', async () => {
    await createDoneTaskWithLearningPullRequest(pool, seeded, 77);
    const merging = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, merging, 42);
    await recordChooserChecklist(pool, merging, ['Open the page']);
    await createTaskInReviewing(pool, seeded);

    const seen = await firstPass();
    expect(
      seen.filter((event) => !event.startsWith('github') && !event.startsWith('webhook'))
    ).toEqual([
      'outside push check failed',
      // The due steps are collected here, once the heads pushed from outside are taken in.
      'spec status update failed',
      'checklist comment update failed',
      'pull request state catch-up failed',
      'learning pull request catch-up failed',
      // The due step's session gets its brief; its stream then closes for good, which interrupts it.
      'session sesn_1 user.message',
      'session sesn_1 user.interrupt',
      'step finished'
    ]);
  });
});
