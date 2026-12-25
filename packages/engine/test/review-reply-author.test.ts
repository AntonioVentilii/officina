import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { ENGINE, type Actor } from '@officina/core';
import { appendTaskEvent, linkPullRequest } from '@officina/db';
import { Pool } from 'pg';
import { applyOrThrow, createTaskInVerifying, resetAndSeed, type Seeded } from '../../db/test/seed';
import { closeForwardedReviews } from '../src/forwarded-reviews';
import { gitHubWith } from './fake-github';

const url = process.env.TEST_DATABASE_URL;

const BUILDER: Actor = { kind: 'agent', role: 'builder', version: 1 };

describe.skipIf(!url)('who the answer to a GitHub review speaks for', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  /**
   * Closes a review the builder answered in its round, the verified head coming from `lastPushBy`:
   * what was said on the pull request, and the reviews whose threads were resolved.
   */
  const closeAfterPushBy = async (lastPushBy: Actor) => {
    const taskId = await createTaskInVerifying(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await appendTaskEvent(pool, {
      taskId,
      actor: ENGINE,
      type: 'review_recorded',
      payload: {
        reviewer: 'github',
        verdict: 'changes',
        notes: 'Typo.',
        by: 'copilot',
        githubReviewId: 5,
        overviewOnly: false
      }
    });
    await pool.query(
      `insert into runs (task_id, stage, runner, agent_role, agent_version, status, result)
       values ($1, 'building', 'managed_agents', 'builder', 1, 'succeeded', $2)`,
      [taskId, { outcome: 'pushed', reviewReply: 'Fixed the typo.' }]
    );
    for (const actor of [BUILDER, lastPushBy])
      await appendTaskEvent(pool, { taskId, actor, type: 'pushed', payload: { headSha: 'abc' } });
    await applyOrThrow(pool, taskId, { type: 'approve' }, seeded.owner);

    const said: string[] = [];
    const resolved: number[] = [];
    const github = gitHubWith({
      replyToReviewThreads: async ({ reviewIds, body }) => {
        said.push(body);
        return [...reviewIds];
      },
      commentOnIssue: async ({ body }) => {
        said.push(body);
        return { id: 1 };
      },
      resolveReviewThreads: async ({ reviewIds }) => {
        resolved.push(...reviewIds);
        return reviewIds.length;
      }
    });
    await closeForwardedReviews(pool, github, {
      taskId,
      ref: { installationId: 99, repo: 'ViciApp/vici-app' },
      pullRequest: 42,
      headSha: 'abc'
    });
    return { said, resolved };
  };

  test("a build a developer handed in is not answered with the agent's earlier words", async () => {
    const byAgent = await closeAfterPushBy(BUILDER);
    expect(byAgent.said).toEqual([expect.stringContaining('Fixed the typo.')]);

    expect(await closeAfterPushBy(seeded.owner)).toEqual({ said: [], resolved: [5] });
  });
});
