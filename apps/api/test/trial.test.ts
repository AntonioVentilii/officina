import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { NO_USAGE } from '@officina/core';
import { finishRun, saveSpecVersion, startRun } from '@officina/db';
import type { RoleTrialPlan, RoleTrialReport } from '@officina/engine';
import { PINNED_MODELS } from '@officina/runner';
import { Pool } from 'pg';
import { createTaskInChoosing, resetAndSeed, type Seeded } from '../../../packages/db/test/seed';
import { gitHubWith } from '../../../packages/engine/test/fake-github';
import { createFakePort, idle, toolUse } from '../../../packages/runner/test/fake-port';
import { trialCommand } from '../src/trial';

const url = process.env.TEST_DATABASE_URL;

const ORIGINAL = {
  userVisible: true,
  approval: { depth: 'device', rationale: 'Opus thought it needed a device.' },
  checklist: ['Open settings on a phone.']
};

const plan = (memberId: string) => ({
  userVisible: true,
  approval: {
    depth: 'test',
    rationale: 'Copy people read on the settings page.',
    verifiers: [{ memberId, reason: 'Requested it.' }]
  },
  checklist: ['Open settings and read the title.']
});

/** Every table a trial must leave alone, by its row count. */
const TABLES = ['tasks', 'runs', 'run_events', 'task_events', 'comments', 'spec_versions'];

describe.skipIf(!url)('trials', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;
  let runId: string;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    await pool.query(
      "update projects set github_installation_id = 99, agent_environment_id = 'env_1' where id = $1",
      [seeded.projectId]
    );
    const taskId = await createTaskInChoosing(pool, seeded);
    await saveSpecVersion(pool, {
      taskId,
      version: 1,
      body: '# Fix copy',
      createdBy: { kind: 'agent', role: 'spec', version: 1 }
    });
    const started = await startRun(pool, {
      taskId,
      stage: 'choosing',
      role: 'chooser',
      agentVersion: 1,
      runner: 'test'
    });
    if (!started.ok) throw new Error(started.error);
    runId = started.runId;
    await finishRun(pool, runId, { status: 'succeeded', usage: NO_USAGE, result: ORIGINAL });
  });

  afterAll(async () => {
    await pool.end();
  });

  const counts = async () =>
    Object.fromEntries(
      await Promise.all(
        TABLES.map(async (table) => [
          table,
          (await pool.query<{ count: string }>(`select count(*) from ${table}`)).rows[0]!.count
        ])
      )
    );

  const setup = (script: () => ReturnType<typeof toolUse>[]) => {
    const agents = createFakePort(() => script());
    const revoked: string[] = [];
    const minted: unknown[] = [];
    const github = gitHubWith({
      runToken: async (_ref, permissions) => {
        minted.push(permissions);
        return 'ghs_read';
      },
      revokeToken: async (token) => {
        revoked.push(token);
      }
    });
    const deps = { agents, github: () => github, models: async () => PINNED_MODELS };
    return { agents, revoked, minted, deps };
  };

  test('with --run, sets the new result beside the original on a read-only mount, and writes nothing to the task', async () => {
    const before = await counts();
    const { agents, revoked, minted, deps } = setup(() => [
      // A verifier who is no member is sent back, as production's check sends it back.
      toolUse(plan('00000000-0000-4000-8000-000000000000')),
      idle('requires_action'),
      toolUse(plan(seeded.ownerId)),
      idle('requires_action'),
      idle('end_turn')
    ]);
    const flags = { 'run-id': runId, tier: 'sonnet', run: true };

    const report = (await trialCommand(pool, deps, 'trial-role', flags)) as RoleTrialReport;
    // A second run reuses the trial agent the first one wrote.
    await trialCommand(pool, deps, 'trial-role', flags);

    expect(report).toMatchObject({
      runId,
      role: 'chooser',
      agentName: 'officina-trial-chooser',
      model: { id: PINNED_MODELS.sonnet, tier: 'sonnet', effort: 'medium' },
      budgetCents: 50,
      repository: { commit: 'abc' },
      result: plan(seeded.ownerId),
      original: { status: 'succeeded', result: ORIGINAL },
      measure: { usage: { costCents: 12 }, requests: 0, peakContext: 0 },
      tokenRevoked: true,
      problems: []
    });
    expect(report.sessionId).toStartWith('sesn_');
    expect(report).not.toHaveProperty('brief');
    expect(agents.sessions[0]!.repository).toEqual({
      url: 'https://github.com/ViciApp/vici-app',
      token: 'ghs_read',
      branch: report.repository.branch,
      commit: 'abc'
    });
    expect(agents.sessions[0]!.model).toEqual({ id: PINNED_MODELS.sonnet, effort: 'medium' });
    expect(minted).toEqual([{ contents: 'read' }, { contents: 'read' }]);
    expect(revoked).toEqual(['ghs_read', 'ghs_read']);
    expect(agents.agentWrites.map(({ agent }) => agent.name)).toEqual(['officina-trial-chooser']);
    expect(await counts()).toEqual(before);
  });

  test('without --run, prints the plan and its brief and spends nothing', async () => {
    const { agents, minted, deps } = setup(() => []);

    const printed = (await trialCommand(pool, deps, 'trial-role', {
      'run-id': runId
    })) as RoleTrialPlan;

    expect(printed.model).toMatchObject({ tier: 'opus', effort: 'medium', reason: 'role default' });
    expect(printed.brief).toContain('## Your decision: the approval plan for the result');
    expect(printed.caveats.length).toBeGreaterThan(0);
    expect(agents.agentWrites).toEqual([]);
    expect(agents.sessions).toEqual([]);
    expect(minted).toEqual([]);
  });

  test('refuses a run of another role, an unknown run and an unknown tier', async () => {
    const { deps } = setup(() => []);
    await pool.query("update runs set agent_role = 'builder' where id = $1", [runId]);

    await expect(trialCommand(pool, deps, 'trial-role', { 'run-id': runId })).rejects.toThrow(
      `run ${runId} is a builder run`
    );
    await expect(trialCommand(pool, deps, 'trial-role', { 'run-id': 'nope' })).rejects.toThrow(
      'run nope not found'
    );
    await pool.query("update runs set agent_role = 'chooser' where id = $1", [runId]);
    await expect(
      trialCommand(pool, deps, 'trial-role', { 'run-id': runId, tier: 'gpt' })
    ).rejects.toThrow('--tier is one of haiku, sonnet, opus');
  });

  test('a build trial waits for the builds of its project, whose ref check would count its push', async () => {
    const { agents, deps } = setup(() => []);
    const { rows } = await pool.query<{ id: string }>('select id from tasks where number = 1');
    const build = await startRun(pool, {
      taskId: rows[0]!.id,
      stage: 'building',
      role: 'builder',
      agentVersion: 1,
      runner: 'test'
    });
    expect(build.ok).toBe(true);

    const flags = { number: '1', base: 'abc', 'budget-usd': '1', run: true };
    await expect(trialCommand(pool, deps, 'trial-build', flags)).rejects.toThrow(
      'wait for the builds of #1 to end'
    );
    expect(agents.sessions).toEqual([]);
  });

  test('a build trial refuses a budget or an attempt that is not one', async () => {
    const { deps } = setup(() => []);
    const flags = { number: '1', base: 'abc', 'budget-usd': '1' };
    for (const budget of ['0', 'ten'])
      await expect(
        trialCommand(pool, deps, 'trial-build', { ...flags, 'budget-usd': budget })
      ).rejects.toThrow('--budget-usd must be a dollar amount');
    for (const attempt of ['0', '1.5'])
      await expect(trialCommand(pool, deps, 'trial-build', { ...flags, attempt })).rejects.toThrow(
        'attempt'
      );
  });
});
