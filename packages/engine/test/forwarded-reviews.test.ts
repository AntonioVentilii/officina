import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { appendTaskEvent, linkPullRequest } from '@officina/db';
import { Pool } from 'pg';
import { applyOrThrow, createTaskInVerifying, resetAndSeed, type Seeded } from '../../db/test/seed';
import { finishVerifiedSpecs } from '../src';
import { closeForwardedReviews } from '../src/forwarded-reviews';
import { gitHubWith } from './fake-github';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('the answer to a review left on GitHub', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    await pool.query('update projects set github_installation_id = 99 where id = $1', [
      seeded.projectId
    ]);
  });

  afterAll(async () => {
    await pool.end();
  });

  /** A review with comments on the code, sent back to the builder. */
  const recordReview = (taskId: string, githubReviewId: number) =>
    appendTaskEvent(pool, {
      taskId,
      actor: { kind: 'engine' },
      type: 'review_recorded',
      payload: {
        reviewer: 'github',
        verdict: 'changes',
        notes: 'Typo.',
        by: 'copilot',
        githubReviewId,
        overviewOnly: false
      }
    });

  /** A new head on the branch, from a build round or from outside Officina. */
  const pushed = (taskId: string, outside = false) =>
    appendTaskEvent(pool, {
      taskId,
      actor: outside ? { kind: 'engine' } : { kind: 'agent', role: 'builder', version: 1 },
      type: 'pushed',
      payload: { headSha: 'abc', ...(outside ? { outside } : {}) }
    });

  test('that GitHub refuses is reported with the threads left open, and never holds the merge', async () => {
    const taskId = await createTaskInVerifying(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await recordReview(taskId, 5);
    await pushed(taskId);
    await pool.query(
      `insert into runs (task_id, stage, runner, agent_role, agent_version, status, result)
       values ($1, 'building', 'managed_agents', 'builder', 1, 'succeeded', $2)`,
      [taskId, { outcome: 'pushed', reviewReply: 'Fixed the typo.' }]
    );
    await applyOrThrow(pool, taskId, { type: 'approve' }, seeded.owner);

    const refused = async () => {
      throw new Error('GitHub 403: Resource not accessible by integration');
    };
    const unanswered =
      'the GitHub reviews were not answered: GitHub 403: Resource not accessible by integration; ' +
      'the review threads were not resolved: GitHub 403: Resource not accessible by integration';
    const github = gitHubWith({
      pullRequest: async () => ({
        node_id: 'PR_1',
        state: 'open',
        merged: false,
        merged_by: null,
        merged_at: null,
        head: { sha: 'abc' }
      }),
      pushFacts: async () => ({ headSha: 'abc', changedPaths: [], addedPaths: [], diffLines: 3 }),
      replyToReviewThreads: refused,
      resolveReviewThreads: refused
    });
    // The merge that cannot be handed over does not hide the answers GitHub refused.
    let reads = 0;
    const thenDown = {
      ...github,
      pullRequest: async (...args: Parameters<typeof github.pullRequest>) => {
        if (++reads > 1) throw new Error('GitHub 502');
        return github.pullRequest(...args);
      }
    };
    expect(await finishVerifiedSpecs(pool, thenDown, [taskId])).toEqual([
      { taskId, error: `${unanswered}; GitHub 502` }
    ]);

    expect(await finishVerifiedSpecs(pool, github, [taskId])).toEqual([
      { taskId, error: unanswered }
    ]);
    const { rowCount } = await pool.query(
      "select 1 from task_events where task_id = $1 and type = 'awaiting_merge'",
      [taskId]
    );
    expect(rowCount).toBe(1);
  });

  test('closes only the threads of the reviews whose fix was verified', async () => {
    const taskId = await createTaskInVerifying(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await recordReview(taskId, 5);
    await pushed(taskId);
    // Overtaken by a push from outside before any builder read it.
    await recordReview(taskId, 7);
    await pushed(taskId, true);
    await applyOrThrow(pool, taskId, { type: 'approve' }, seeded.owner);
    const resolved: number[][] = [];
    const github = gitHubWith({
      resolveReviewThreads: async ({ reviewIds }) => {
        resolved.push([...reviewIds]);
        return reviewIds.length;
      }
    });
    // It lands once the pass that closes the first is under way.
    await recordReview(taskId, 6);
    expect(
      await closeForwardedReviews(pool, github, {
        taskId,
        ref: { installationId: 99, repo: 'ViciApp/vici-app' },
        pullRequest: 42,
        headSha: 'abc'
      })
    ).toEqual([]);
    expect(resolved).toEqual([[5]]);
  });
});
