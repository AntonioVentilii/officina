import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import { ENGINE } from '@officina/core';
import {
  appendTaskEvent,
  hasTaskEvent,
  holdGitHubReview,
  inTransaction,
  linkPullRequest,
  recordRunRefs,
  saveAgentVersion,
  startRun
} from '@officina/db';
import { createGitHubClient } from '@officina/github';
import { PINNED_RESOLVER, RUNNER, RUNNER_ROLES } from '@officina/runner';
import { Pool } from 'pg';
import {
  applyOrThrow,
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
const AGENTS_DIR = join(import.meta.dir, '../../../agents');
/** The session of the run the last process left. */
const ORPHAN = 'sesn_old';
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
   * Starts the engine with a GitHub that is down, or answers as `answer` says, waits for its first pass and the steps it started,
   * and returns what happened, in order: log lines, GitHub calls and what was sent to a session.
   */
  const firstPass = async (
    atBoot: () => Promise<void> = async () => {},
    answer: (pathname: string) => Response = (pathname) =>
      pathname.endsWith('/access_tokens')
        ? Response.json({ token: 'ghs_1', expires_at: '2999-01-01T00:00:00Z' })
        : new Response('down', { status: 502 }),
    promptsDir?: string
  ) => {
    const seen: string[] = [];
    const down = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const { pathname } = new URL(input.toString());
        if (!pathname.endsWith('/access_tokens'))
          seen.push(`github ${init?.method ?? 'GET'} ${pathname}`);
        return answer(pathname);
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
          // The boot fails every run it finds, so one a pass must stop starts once it is done.
          if (sessionId === ORPHAN) await atBoot();
        }
      },
      models: PINNED_RESOLVER,
      intervalMs: 600_000,
      publicUrl: 'https://officina.example',
      ...(promptsDir ? { promptsDir } : {}),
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

  const runOn = async (taskId: string, stage: string, role: string, session = ORPHAN) => {
    const run = await startRun(pool, { taskId, stage, role, agentVersion: 1, runner: RUNNER });
    if (!run.ok) throw new Error('the run did not start');
    await pool.query('update runs set external_id = $2 where id = $1', [run.runId, session]);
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

  test('the agents are synced with the prompts at boot, and a sync that fails stops nothing', async () => {
    // The versions the seed recorded carry this hash; a synced one carries its definition's.
    const synced = async () =>
      (await pool.query("select 1 from agent_versions where definition_hash <> 'h'")).rowCount;
    const failed = await firstPass(undefined, undefined, '/nowhere');
    expect(failed).toContain('agent sync failed, keeping the recorded versions');
    expect(await synced()).toBe(0);

    expect(await firstPass(undefined, undefined, AGENTS_DIR)).toContain('agents synced');
    expect(await synced()).toBe(RUNNER_ROLES.length);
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

  test('a pass stops the runs nobody needs any more', async () => {
    await runOn(await createTaskInReviewing(pool, seeded), 'reviewing', 'reviewer_spec');
    const [taken, paused, stale] = [
      await createTaskInReviewing(pool, seeded),
      await createTaskInReviewing(pool, seeded),
      await createTaskInReviewing(pool, seeded)
    ];
    const seen = await firstPass(async () => {
      await runOn(taken, 'building', 'builder', 'sesn_taken');
      await pool.query('update tasks set assignee = $2 where id = $1', [
        taken,
        { kind: 'member', memberId: seeded.ownerId }
      ]);
      await runOn(paused, 'reviewing', 'reviewer_spec', 'sesn_paused');
      await applyOrThrow(pool, paused, { type: 'pause' }, seeded.owner);
      const staleRun = await runOn(stale, 'reviewing', 'reviewer_spec', 'sesn_stale');
      await pool.query(
        "update runs set created_at = now() - interval '1 day', started_at = now() - interval '1 day' where id = $1",
        [staleRun]
      );
    });
    for (const [said, session] of [
      ['taken over run stopped', 'sesn_taken'],
      ['paused run stopped', 'sesn_paused'],
      ['stale run failed', 'sesn_stale']
    ] as const) {
      expect(seen).toContain(said);
      expect(seen).toContain(`session ${session} user.interrupt`);
    }
  });

  test('a pass takes up what was left to it: reviews, comments, an accept, auto-merge and deliveries', async () => {
    await createDoneTaskWithLearningPullRequest(pool, seeded, 77);
    // An accept whose record was lost, on a learning nobody has decided since.
    await pool.query(
      `update learnings set status = 'proposed', pr_url = null, pr_number = null,
         accept_attempt = gen_random_uuid(), accept_attempted_by = $1`,
      [seeded.ownerId]
    );
    const reviewed = await createTaskInReviewing(pool, seeded);
    await linkPullRequest(pool, reviewed, 43);
    await inTransaction(pool, (client) =>
      holdGitHubReview(client, reviewed, {
        reviewId: 5,
        pullRequest: 43,
        headSha: 'abc',
        by: 'octocat',
        notes: 'Rename it.',
        overviewOnly: false
      })
    );
    await pool.query(
      `update projects set config = jsonb_set(config, '{pull_request}', '{"review_bots": ["bot[bot]"]}')`
    );
    const commented = await createTaskInReviewing(pool, seeded);
    await linkPullRequest(pool, commented, 45);
    await pool.query(
      `insert into task_events (task_id, actor, type, payload, created_at)
       values ($1, $2, 'github_comment_seen', $3, now() - interval '1 hour')`,
      [commented, ENGINE, { commentId: 6, by: 'bot[bot]', body: 'Rename it.', updatedAt: null }]
    );
    const merged = await createTaskInReviewing(pool, seeded);
    await linkPullRequest(pool, merged, 44);
    await appendTaskEvent(pool, {
      taskId: merged,
      actor: ENGINE,
      type: 'github_auto_merge',
      payload: { pullRequest: 44 }
    });
    const seen = await firstPass();
    expect(await hasTaskEvent(pool, commented, 'github_comment_handled', { commentId: 6 })).toBe(
      true
    );
    // GitHub is down, so each says that it was tried.
    for (const said of [
      'held review forwarding failed',
      'learning accept catch-up failed',
      'auto-merge cancel failed',
      'webhook redelivery failed'
    ])
      expect(seen).toContain(said);
  });

  test("the next pass waits until GitHub's rate limit resets", async () => {
    await linkPullRequest(pool, await createTaskInMerging(pool, seeded), 42);
    const resetAt = Math.ceil(Date.now() / 1000) + 1800;
    const seen = await firstPass(
      undefined,
      () =>
        new Response('API rate limit exceeded', {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetAt) }
        })
    );
    expect(seen).toContain('next pass held');
  });

  test('the first pass clears what has expired', async () => {
    await pool.query(
      `insert into webhook_deliveries (id, event, received_at) values ('old', 'push', now() - interval '1 year')`
    );
    await firstPass();
    expect((await pool.query('select 1 from webhook_deliveries')).rowCount).toBe(0);
  });
});
