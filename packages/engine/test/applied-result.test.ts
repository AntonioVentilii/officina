import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { ENGINE, type Actor } from '@officina/core';
import {
  failOrphanedRuns,
  latestChosenChecklist,
  linkPullRequest,
  loadTask,
  saveAgentVersion
} from '@officina/db';
import { Pool } from 'pg';
import {
  PLAN,
  applyOrThrow,
  createTaskInChoosing,
  createTaskInMerging,
  createTaskInReviewing,
  recordChooserChecklist,
  resetAndSeed,
  type Seeded
} from '../../db/test/seed';
import { createFakePort, idle, toolUse } from '../../runner/test/fake-port';
import { finishVerifiedSpecs, runAgentStep, type EngineDependencies } from '../src';
import { gitHubWith } from './fake-github';

const url = process.env.TEST_DATABASE_URL;
const PUBLIC_URL = 'https://officina.example';
const COPY = 'src/lib/constants/messages/en.ts';

const agent = (role: 'builder' | 'reviewer_spec' | 'reviewer_correctness' | 'chooser') =>
  ({ kind: 'agent', role, version: 1 }) satisfies Actor;

/** A session that ends with this result. */
const resultOf = (result: unknown) => createFakePort(() => [toolUse(result), idle('end_turn')]);

const chosen = (item: string) =>
  resultOf({
    userVisible: true,
    approval: { depth: 'test', rationale: 'Read it.' },
    checklist: [item],
    beforeAfter: []
  });

const openAt = (sha: string) => async () => ({
  node_id: 'PR_42',
  state: 'open' as const,
  merged: false,
  merged_by: null,
  merged_at: null,
  head: { sha }
});

const pushed = (headSha: string) => ({
  headSha,
  changedPaths: [COPY],
  addedPaths: [],
  diffLines: 4
});

describe.skipIf(!url)('a result the task took', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    await pool.query(
      "update projects set github_installation_id = 99, agent_environment_id = 'env_1' where id = $1",
      [seeded.projectId]
    );
    for (const role of ['builder', 'chooser', 'reviewer_spec'])
      await saveAgentVersion(pool, {
        role,
        externalAgentId: `agent_${role}`,
        version: 1,
        definitionHash: 'hash'
      });
  });

  afterAll(async () => {
    await pool.end();
  });

  const approveReviews = async (taskId: string) => {
    for (const role of ['reviewer_spec', 'reviewer_correctness'] as const)
      await applyOrThrow(
        pool,
        taskId,
        { type: 'review', verdict: 'approve', notes: 'ok' },
        agent(role)
      );
  };

  const stageOf = async (taskId: string) => (await loadTask(pool, taskId))?.task.stage;

  const runsOf = async (taskId: string, role: string) =>
    (
      await pool.query<{ status: string }>(
        'select status from runs where task_id = $1 and agent_role = $2 order by created_at',
        [taskId, role]
      )
    ).rows.map((run) => run.status);

  /**
   * Runs a step whose process stops at the GitHub call `stopAt` is given to: the call never
   * answers, and the next boot fails the run.
   */
  const stopDuring = async (
    taskId: string,
    role: 'builder' | 'chooser',
    depsWith: (stopAt: () => Promise<never>) => Pick<EngineDependencies, 'github' | 'agents'>
  ) => {
    const { promise: reached, resolve } = Promise.withResolvers<void>();
    const stopAt = () => {
      resolve();
      return new Promise<never>(() => {});
    };
    void runAgentStep({ pool, publicUrl: PUBLIC_URL, ...depsWith(stopAt) }, taskId, role);
    await reached;
    await failOrphanedRuns(pool);
  };

  /** The pool, which loses its connection the first time a run's end is written. */
  const losingTheEnd = () => {
    let lost = false;
    const query = (text: string, values?: unknown[]) => {
      if (lost || !text.startsWith('update runs set list_cost_cents'))
        return pool.query(text, values);
      lost = true;
      return Promise.reject(new Error('Connection terminated unexpectedly'));
    };
    return new Proxy(pool, {
      get: (target, key) => {
        if (key === 'query') return query;
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
  };

  test("a checklist stays when the end of the chooser's run is lost", async () => {
    const taskId = await createTaskInChoosing(pool, seeded);
    const step = runAgentStep(
      {
        pool: losingTheEnd(),
        publicUrl: PUBLIC_URL,
        agents: chosen('Open it'),
        github: gitHubWith({ installationToken: async () => 'token' })
      },
      taskId,
      'chooser'
    );
    await expect(step).rejects.toThrow('Connection terminated unexpectedly');
    expect(await stageOf(taskId)).toBe('verifying');
    expect((await latestChosenChecklist(pool, taskId))?.checklist).toEqual(['Open it']);
  });

  test('nobody is asked to retry a review the task took when the end of its run is lost', async () => {
    const taskId = await createTaskInReviewing(pool, seeded);
    const step = runAgentStep(
      {
        pool: losingTheEnd(),
        publicUrl: PUBLIC_URL,
        agents: resultOf({ outcome: 'approve', summary: 'As planned.' }),
        github: gitHubWith({ installationToken: async () => 'token' })
      },
      taskId,
      'reviewer_spec'
    );
    await expect(step).rejects.toThrow('Connection terminated unexpectedly');
    const task = (await loadTask(pool, taskId))?.task;
    expect(task?.reviews).toMatchObject({ reviewer_spec: 'approve' });
    expect(task?.blocked).toBeNull();
  });

  test("each round's chooser writes its own checklist on the pull request, under its own head", async () => {
    const taskId = await createTaskInChoosing(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const written: string[] = [];
    const choose = (item: string) =>
      runAgentStep(
        {
          pool,
          publicUrl: PUBLIC_URL,
          agents: chosen(item),
          github: gitHubWith({
            installationToken: async () => 'token',
            pullRequest: openAt(written.length ? 'def' : 'abc'),
            commentOnIssue: async ({ body }) => {
              written.push(body);
              return { id: 7 };
            },
            editComment: async ({ body }) => {
              written.push(body);
            }
          })
        },
        taskId,
        'chooser'
      );

    expect(await choose('Read the title')).toEqual({ status: 'applied' });
    expect(written).toHaveLength(1);
    expect(written[0]).toContain('- [ ] **1.** Read the title');

    await applyOrThrow(pool, taskId, { type: 'request_changes', note: 'Shorter.' }, seeded.owner);
    await applyOrThrow(
      pool,
      taskId,
      { type: 'push', ...pushed('def'), catalogPages: {} },
      agent('builder')
    );
    await approveReviews(taskId);

    expect(await choose('Read the shorter title')).toEqual({ status: 'applied' });
    expect(written).toHaveLength(2);
    const [current, earlier] = written[1]!.split('Earlier rounds');
    expect(current).toContain('Commit `def`');
    expect(current).toContain('- [ ] **1.** Read the shorter title');
    expect(earlier).toContain('- [ ] **1.** Read the title');
  });

  test('a checklist applied before the process stopped is the one people check', async () => {
    const taskId = await createTaskInChoosing(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await recordChooserChecklist(pool, taskId, ['Read the plan']);
    await stopDuring(taskId, 'chooser', (stopAt) => ({
      agents: chosen('Read the title'),
      github: gitHubWith({
        installationToken: async () => 'token',
        pullRequest: openAt('abc'),
        commentOnIssue: stopAt
      })
    }));

    expect(await stageOf(taskId)).toBe('verifying');
    expect(await runsOf(taskId, 'chooser')).toEqual(['succeeded', 'failed']);
    expect((await latestChosenChecklist(pool, taskId))?.checklist).toEqual(['Read the title']);
  });

  test('a checklist recorded but never applied is not shown', async () => {
    const taskId = await createTaskInChoosing(pool, seeded);
    await recordChooserChecklist(pool, taskId, ['Read the plan']);
    await pool.query(
      `insert into runs (task_id, stage, runner, agent_role, agent_version, status, result)
       values ($1, 'choosing', 'managed_agents', 'chooser', 1, 'failed', $2)`,
      [taskId, { userVisible: true, checklist: ['Read the title'], error: 'the engine restarted' }]
    );
    expect((await latestChosenChecklist(pool, taskId))?.checklist).toEqual(['Read the plan']);
  });

  test('an answer to a review applied before the process stopped still reaches the reviewer', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await applyOrThrow(
      pool,
      taskId,
      {
        type: 'github_review',
        headSha: 'abc',
        by: 'alice',
        source: { reviewId: 5 },
        notes: 'Shorter.',
        overviewOnly: false
      },
      ENGINE
    );
    await stopDuring(taskId, 'builder', (stopAt) => ({
      agents: resultOf({
        outcome: 'pushed',
        branch: 'officina/task-1',
        prTitle: 'fix(copy): shorten the title',
        verified: [],
        notVerified: [],
        reviewReply: 'Shortened it.'
      }),
      github: gitHubWith({
        runToken: async () => 'token',
        revokeToken: async () => {},
        refSnapshot: async () => ({ branches: { main: 'main1' }, tags: {} }),
        readFile: async () => null,
        pushFacts: async () => pushed('def'),
        failedChecks: stopAt
      })
    }));
    expect(await stageOf(taskId)).toBe('reviewing');
    expect(await runsOf(taskId, 'builder')).toEqual(['failed']);

    await approveReviews(taskId);
    await applyOrThrow(
      pool,
      taskId,
      { type: 'choose', userVisible: true, plan: PLAN },
      agent('chooser')
    );
    await applyOrThrow(pool, taskId, { type: 'approve' }, seeded.owner);
    const answers: string[] = [];
    await finishVerifiedSpecs(
      pool,
      gitHubWith({
        pullRequest: openAt('def'),
        pushFacts: async () => pushed('def'),
        readFile: async () => null,
        replyToReviewThreads: async ({ body }) => {
          answers.push(body);
          return [5];
        },
        resolveReviewThreads: async () => 1
      }),
      [taskId]
    );
    expect(answers).toEqual([
      'Answer to the review by `alice`, about commit `def`.\n\nShortened it.'
    ]);
  });
});
