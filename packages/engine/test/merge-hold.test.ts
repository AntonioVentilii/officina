import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { ENGINE, type Actor, type Command } from '@officina/core';
import { linkPullRequest } from '@officina/db';
import { Pool } from 'pg';
import {
  PLAN,
  applyOrThrow,
  createTaskInMerging,
  resetAndSeed,
  type Seeded
} from '../../db/test/seed';
import { finishVerifiedSpecs, type OnBehalf } from '../src';
import { gitHubWith } from './fake-github';

const url = process.env.TEST_DATABASE_URL;

const agent = (role: 'builder' | 'reviewer_spec' | 'reviewer_correctness' | 'chooser'): Actor => ({
  kind: 'agent',
  role,
  version: 1
});

describe.skipIf(!url)('a task held at merging', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    await pool.query(
      `update projects set github_installation_id = 99,
         config = jsonb_set(jsonb_set(config, '{pull_request}', '{"auto_merge": true}'),
           '{docs,spec_dir}', '"docs/specs"') where id = $1`,
      [seeded.projectId]
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  /**
   * A task verified at `def` after a GitHub review sent it back once, whose result GitHub may merge
   * on its own.
   */
  const taskToHandOver = async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const steps: [Command, Actor][] = [
      [
        {
          type: 'github_review',
          headSha: 'abc',
          by: 'alice',
          source: { reviewId: 5 },
          notes: 'Shorter.',
          overviewOnly: false
        },
        ENGINE
      ],
      [
        {
          type: 'push',
          headSha: 'def',
          changedPaths: ['src/lib/constants/messages/en.ts'],
          addedPaths: [],
          catalogPages: {},
          diffLines: 4
        },
        agent('builder')
      ],
      [{ type: 'review', verdict: 'approve', notes: 'ok' }, agent('reviewer_spec')],
      [{ type: 'review', verdict: 'approve', notes: 'ok' }, agent('reviewer_correctness')],
      [{ type: 'choose', userVisible: true, plan: PLAN }, agent('chooser')],
      [{ type: 'approve' }, seeded.owner]
    ];
    for (const [command, actor] of steps) await applyOrThrow(pool, taskId, command, actor);
    await pool.query(
      `update tasks set approval_plans = jsonb_set(approval_plans, '{verifying,merge}', '"auto"')
       where id = $1`,
      [taskId]
    );
    return taskId;
  };

  /** GitHub as the pass sees it: what it wrote there, and the head the pull request holds. */
  const github = (options: { onApprove?: () => Promise<unknown> } = {}) => {
    const written: string[] = [];
    const at = { head: 'def' };
    const pullRequest = async () => ({
      node_id: 'PR_42',
      state: 'open' as const,
      merged: false,
      merged_by: null,
      merged_at: null,
      head: { sha: at.head }
    });
    const port = gitHubWith({
      pullRequest,
      pushFacts: async () => {
        written.push('spec status');
        return { headSha: at.head, changedPaths: [], addedPaths: [], diffLines: 1 };
      },
      resolveReviewThreads: async () => {
        written.push('review closed');
        return 1;
      }
    });
    const onBehalf: OnBehalf = {
      publicUrl: 'https://officina.example',
      tokenFor: async () => ({ token: 'token', login: 'antonio', userId: 7 }),
      asUser: {
        pullRequest,
        reviews: async () => [],
        approve: async () => {
          written.push('approval');
          await options.onApprove?.();
          return {};
        },
        mergeWhenReady: async () => {
          written.push('auto-merge');
          return 'auto_merge' as const;
        },
        requestCopilotReview: async () => 'requested' as const
      }
    };
    return {
      written,
      at,
      pass: (taskId: string) => finishVerifiedSpecs(pool, port, [taskId], onBehalf)
    };
  };

  const heldHeads = async (taskId: string) =>
    (
      await pool.query<{ head: string }>(
        `select payload->>'headSha' as head from task_events
         where task_id = $1 and type = 'merge_held'`,
        [taskId]
      )
    ).rows.map((row) => row.head);

  const leftToPeople = async (taskId: string) =>
    (
      await pool.query(`select 1 from task_events where task_id = $1 and type = 'awaiting_merge'`, [
        taskId
      ])
    ).rowCount;

  const HOLDS: { name: string; hold: Command; release: Command }[] = [
    { name: 'paused', hold: { type: 'pause' }, release: { type: 'resume' } },
    {
      name: 'blocked',
      hold: { type: 'block', question: 'Before the launch?', askedOf: { role: 'maintainer' } },
      release: { type: 'answer', text: 'Go on.' }
    }
  ];

  for (const { name, hold, release } of HOLDS)
    test(`a ${name} task is handed over only once the hold ends`, async () => {
      const taskId = await taskToHandOver();
      const { written, pass } = github();
      await applyOrThrow(pool, taskId, hold, seeded.owner);
      expect(await pass(taskId)).toEqual([]);
      expect(written).toEqual([]);

      await applyOrThrow(pool, taskId, release, seeded.owner);
      expect(await pass(taskId)).toEqual([]);
      expect(written).toEqual(['spec status', 'review closed', 'approval', 'auto-merge']);
    });

  test('a pause that lands while the result is approved keeps auto-merge off', async () => {
    const taskId = await taskToHandOver();
    const { written, pass } = github({
      onApprove: () => applyOrThrow(pool, taskId, { type: 'pause' }, seeded.owner)
    });
    expect(await pass(taskId)).toEqual([]);
    expect(written).toEqual(['spec status', 'review closed', 'approval']);
  });

  for (const { name, hold, release } of HOLDS)
    test(`a task ${name} while its result is approved is left to a person only once the hold ends`, async () => {
      await pool.query(`update projects set config = config #- '{pull_request,auto_merge}'`);
      const taskId = await taskToHandOver();
      const { pass } = github({ onApprove: () => applyOrThrow(pool, taskId, hold, seeded.owner) });
      expect(await pass(taskId)).toEqual([]);
      expect(await leftToPeople(taskId)).toBe(0);

      await applyOrThrow(pool, taskId, release, seeded.owner);
      expect(await github().pass(taskId)).toEqual([]);
      expect(await leftToPeople(taskId)).toBe(1);
    });

  test('a head nobody verified is still recorded while the task is held, for auto-merge to be turned off', async () => {
    const taskId = await taskToHandOver();
    const { written, at, pass } = github();
    await pass(taskId);
    await applyOrThrow(pool, taskId, { type: 'pause' }, seeded.owner);
    at.head = 'later';
    written.length = 0;
    expect(await pass(taskId)).toEqual([]);
    expect(written).toEqual([]);
    expect(await heldHeads(taskId)).toEqual(['later']);
  });
});
