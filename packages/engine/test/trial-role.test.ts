import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { NO_USAGE, parseProjectConfig, type Actor } from '@officina/core';
import {
  addComment,
  appendTaskEvent,
  createTask,
  finishRun,
  insertLearnings,
  linkPullRequest,
  loadRun,
  loadTaskContext,
  saveSpecVersion,
  startRun
} from '@officina/db';
import { PINNED_MODELS, PROMPTS_DIR, trialAgent } from '@officina/runner';
import { Pool } from 'pg';
import {
  applyOrThrow,
  createReadyTask,
  createTaskInChoosing,
  createTaskInMerging,
  createTaskInReviewing,
  resetAndSeed,
  type Seeded
} from '../../db/test/seed';
import {
  planRoleTrial,
  roleTrialChoice,
  TrialError,
  trialRoleOf,
  type RoleTrialInput
} from '../src';

const url = process.env.TEST_DATABASE_URL;

const CONFIG_CAVEAT =
  "the project's config is today's: its lanes, approvals and paths may differ from the run's";

const agent = (role: 'interviewer' | 'spec'): Actor => ({ kind: 'agent', role, version: 1 });

/** Rows written after this land on a later millisecond than the run's start, as in real use. */
const tick = () => Bun.sleep(3);

describe.skipIf(!url)('a role trial plan', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    await pool.query(
      "update projects set github_installation_id = 99, agent_environment_id = 'env_1' where id = $1",
      [seeded.projectId]
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  /** A finished run of `role` that starts now, with the result it stored. */
  const pastRun = async (taskId: string, stage: string, role: string, result: unknown) => {
    await tick();
    const started = await startRun(pool, { taskId, stage, role, agentVersion: 1, runner: 'test' });
    if (!started.ok) throw new Error(started.error);
    // A session takes time: the run finishes after the moment it started.
    await tick();
    await finishRun(pool, started.runId, { status: 'succeeded', usage: NO_USAGE, result });
    await tick();
    return started.runId;
  };

  const inputFor = async (runId: string): Promise<RoleTrialInput> => {
    const run = (await loadRun(pool, runId))!;
    const role = trialRoleOf(run);
    const context = (await loadTaskContext(pool, run.taskId))!;
    const config = parseProjectConfig(context.rawConfig);
    if (!config.ok) throw new Error(config.errors.join('\n'));
    const choice = roleTrialChoice(role, null);
    return {
      run,
      role,
      context,
      config: config.config,
      definition: await trialAgent(PROMPTS_DIR, PINNED_MODELS, role),
      model: { ...choice, id: PINNED_MODELS[choice.tier] },
      budgetCents: 50
    };
  };

  const spec = (taskId: string, version: number, body: string) =>
    saveSpecVersion(pool, { taskId, version, body, createdBy: agent('spec') });

  test('the interviewer reads the thread and the questions asked up to its start, nothing later', async () => {
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Wager wording',
      requesterId: seeded.ownerId
    });
    await addComment(pool, task.id, seeded.owner, 'Battles say Wager. Fix it.');
    await appendTaskEvent(pool, {
      taskId: task.id,
      actor: agent('interviewer'),
      type: 'blocked',
      payload: { blocked: { question: 'Which screens?', askedOf: { role: 'requester' } } }
    });
    await addComment(pool, task.id, seeded.owner, 'All of them.');
    const runId = await pastRun(task.id, 'request', 'interviewer', { decision: 'complete' });
    await addComment(pool, task.id, seeded.owner, 'Written after the run.');

    const plan = await planRoleTrial(pool, await inputFor(runId));

    expect(plan).toMatchObject({
      runId,
      role: 'interviewer',
      stage: 'request',
      agentName: 'officina-trial-interviewer',
      model: { tier: 'opus', effort: 'medium', reason: 'role default' },
      budgetCents: 50,
      repository: { branch: 'main', commit: null }
    });
    expect(plan.brief).toContain('Battles say Wager. Fix it.');
    expect(plan.brief).toContain('All of them.');
    expect(plan.brief).not.toContain('Written after the run.');
    expect(plan.brief).toContain('Questions asked so far: 1 of 4');
    expect(plan.caveats).toEqual([
      CONFIG_CAVEAT,
      'the repository is `main` as it is today: the commit it held then was not recorded'
    ]);
  });

  test('the chooser judges the spec, the push and the plan of its moment, at the commit it saw', async () => {
    const taskId = await createTaskInChoosing(pool, seeded);
    await spec(taskId, 1, '# Fix copy\n\nThe spec it planned for.');
    const runId = await pastRun(taskId, 'choosing', 'chooser', { checklist: ['Read it'] });
    await spec(taskId, 2, '# Fix copy\n\nA later spec.');
    await appendTaskEvent(pool, {
      taskId,
      actor: { kind: 'engine' },
      type: 'pushed',
      payload: { headSha: 'def', changedPaths: ['src/later.ts'], diffLines: 9 }
    });

    const plan = await planRoleTrial(pool, await inputFor(runId));

    expect(plan.repository).toEqual({ branch: expect.stringContaining('task-'), commit: 'abc' });
    expect(plan.brief).toContain('The spec it planned for.');
    expect(plan.brief).toContain('Approved spec (version 1)');
    expect(plan.brief).not.toContain('A later spec.');
    expect(plan.brief).toContain('## Your decision: the approval plan for the result');
    expect(plan.brief).toContain('src/lib/constants/messages/en.ts');
    expect(plan.brief).not.toContain('src/later.ts');
    expect(plan.brief).toContain('User-visible so far: yes');
    expect(plan.brief).toContain(`\`${seeded.ownerId}\` Antonio, owner`);
    expect(plan.caveats).toEqual([
      CONFIG_CAVEAT,
      "the project's members, their roles and domains are today's"
    ]);
  });

  test('the spec reviewer reviews the head pushed before it started, not one pushed after', async () => {
    const taskId = await createTaskInReviewing(pool, seeded);
    await spec(taskId, 1, '# Fix copy\n\nChange the wording.');
    await linkPullRequest(pool, taskId, 77);
    const runId = await pastRun(taskId, 'reviewing', 'reviewer_spec', { verdict: 'approve' });
    await appendTaskEvent(pool, {
      taskId,
      actor: { kind: 'engine' },
      type: 'pushed',
      payload: { headSha: 'def', changedPaths: ['src/later.ts'], diffLines: 9 }
    });
    await appendTaskEvent(pool, {
      taskId,
      actor: { kind: 'engine' },
      type: 'pull_request_closed',
      payload: { pullRequest: 77 }
    });
    await linkPullRequest(pool, taskId, 78);

    const plan = await planRoleTrial(pool, await inputFor(runId));

    expect(plan.repository.commit).toBe('abc');
    expect(plan.brief).toContain(
      '`HEAD` is `abc`, the head Officina took in for review and checked against pull request #77.'
    );
    expect(plan.brief).not.toContain('#78');
    expect(plan.model).toMatchObject({ tier: 'opus', effort: 'medium' });
    expect(plan.brief).toContain('Change the wording.');
    expect(plan.brief).toContain('git diff --stat origin/main...HEAD');
    expect(plan.brief).toContain('src/lib/constants/messages/en.ts');
    expect(plan.brief).not.toContain('src/later.ts');
    expect(plan.caveats).toEqual([CONFIG_CAVEAT]);
  });

  /** A task whose first push, at `big1`, the size check held, answered with one of its options. */
  const heldForSize = async (pick: 'split' | 'allowance') => {
    const paths = ['src/lib/constants/messages/en.ts'];
    const { id } = await createReadyTask(pool, seeded, 'Fix copy', paths);
    const builder = { kind: 'agent', role: 'builder' } as const;
    await applyOrThrow(
      pool,
      id,
      { type: 'dispatch', assignee: builder, openInLane: 0 },
      { kind: 'engine' }
    );
    const held = await applyOrThrow(
      pool,
      id,
      {
        type: 'push',
        headSha: 'big1',
        changedPaths: paths,
        addedPaths: [],
        catalogPages: {},
        diffLines: 50_000
      },
      { ...builder, version: 1 }
    );
    const option = held.task.blocked?.[pick]?.option;
    if (!option) throw new Error('the size check held nothing');
    await applyOrThrow(pool, id, { type: 'answer', text: 'This one.', option }, seeded.owner);
    return id;
  };

  test('the chooser of a task whose only push was held for its size reads the default branch', async () => {
    const taskId = await heldForSize('split');
    const runId = await pastRun(taskId, 'spec_review', 'chooser', {});

    const plan = await planRoleTrial(pool, await inputFor(runId));

    expect(plan.repository).toEqual({ branch: 'main', commit: null });
  });

  test('the spec reviewer reads the push a person allowed over the size limit', async () => {
    const taskId = await heldForSize('allowance');
    const runId = await pastRun(taskId, 'reviewing', 'reviewer_spec', { verdict: 'approve' });

    const plan = await planRoleTrial(pool, await inputFor(runId));

    expect(plan.repository.commit).toBe('big1');
  });

  test('a reviewer that started before any pull request was linked names none', async () => {
    const taskId = await createTaskInReviewing(pool, seeded);
    await spec(taskId, 1, '# Fix copy\n\nChange the wording.');
    const runId = await pastRun(taskId, 'reviewing', 'reviewer_spec', { verdict: 'approve' });
    await linkPullRequest(pool, taskId, 77);

    const plan = await planRoleTrial(pool, await inputFor(runId));

    expect(plan.repository.commit).toBe('abc');
    expect(plan.brief).toContain(
      '`HEAD` is `abc`, the head Officina took in for review. That is what you review'
    );
    expect(plan.brief).not.toContain('pull request #77');
  });

  test('says what it could not rebuild: no stored spec, no push to mount', async () => {
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Fix copy',
      requesterId: seeded.ownerId
    });
    const runId = await pastRun(task.id, 'reviewing', 'reviewer_spec', { verdict: 'approve' });

    const plan = await planRoleTrial(pool, await inputFor(runId));

    expect(plan.repository).toEqual({ branch: 'main', commit: null });
    expect(plan.caveats).toEqual([
      CONFIG_CAVEAT,
      'the repository is `main` as it is today: the commit it held then was not recorded',
      'no spec version was stored before the run started'
    ]);
  });

  test('the learner looks back at the closed task as it stood, without what it proposed itself', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await applyOrThrow(
      pool,
      taskId,
      { type: 'merged', pullRequest: 42, by: null, at: null },
      { kind: 'engine' }
    );
    await spec(taskId, 1, '# Fix copy\n\nThe final spec.');
    const earlierRun = await pastRun(taskId, 'merging', 'chooser', {});
    const learning = (title: string) => ({
      title,
      lesson: 'A lesson.',
      evidence: 'Some evidence.',
      target: 'docs' as const,
      edit: { file: 'AGENTS.md', text: 'More.' }
    });
    await insertLearnings(pool, {
      projectId: seeded.projectId,
      taskId,
      runId: earlierRun,
      learnings: [learning('Learned before')]
    });
    const runId = await pastRun(taskId, 'done', 'learner', { learnings: [] });
    await insertLearnings(pool, {
      projectId: seeded.projectId,
      taskId,
      runId,
      learnings: [learning('Proposed by the replayed run')]
    });
    await addComment(pool, taskId, seeded.owner, 'Written after the run.');

    const plan = await planRoleTrial(pool, await inputFor(runId));

    expect(plan.repository).toEqual({ branch: 'main', commit: null });
    expect(plan.brief).toContain('role: learner');
    expect(plan.brief).toContain('The final spec.');
    expect(plan.brief).toContain('Learned before');
    expect(plan.brief).not.toContain('Proposed by the replayed run');
    expect(plan.brief).not.toContain('Written after the run.');
    // Its own run had not finished when it read the runs.
    expect(plan.brief).toContain('- learner at done: running');
    expect(plan.caveats).toEqual([
      CONFIG_CAVEAT,
      'the repository is `main` as it is today: the commit it held then was not recorded',
      "the earlier learnings show today's status, and the members their names today, not as they were then"
    ]);
  });

  test('refuses a learner run that rewrote a learning rather than looking back', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    const runId = await pastRun(taskId, 'done', 'learner', { learnings: [] });
    await insertLearnings(pool, {
      projectId: seeded.projectId,
      taskId,
      runId,
      learnings: [
        {
          title: 'A learning',
          lesson: 'A lesson.',
          evidence: 'Some evidence.',
          target: 'docs',
          edit: { file: 'AGENTS.md', text: 'More.' }
        }
      ]
    });
    await pool.query(
      'update runs set learning_id = (select id from learnings limit 1) where id = $1',
      [runId]
    );

    await expect(planRoleTrial(pool, await inputFor(runId))).rejects.toThrow(
      "rewrote a learning's edit"
    );
  });
});

describe('a role trial', () => {
  test('replays only the interviewer, the chooser, the spec reviewer and the learner', () => {
    expect(trialRoleOf({ id: 'r1', role: 'reviewer_spec' })).toBe('reviewer_spec');
    expect(() => trialRoleOf({ id: 'r1', role: 'builder' })).toThrow(TrialError);
    expect(() => trialRoleOf({ id: 'r1', role: 'builder' })).toThrow(
      'run r1 is a builder run: a role trial replays interviewer, chooser, reviewer_spec, learner'
    );
  });

  test("runs on the role's own model, or on the tier asked for at the role's effort", () => {
    expect(roleTrialChoice('chooser', null)).toEqual({
      tier: 'opus',
      effort: 'medium',
      reason: 'role default'
    });
    expect(roleTrialChoice('reviewer_spec', 'haiku')).toEqual({
      tier: 'haiku',
      effort: 'medium',
      reason: 'chosen for the trial'
    });
  });
});
