import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  branchForLearning,
  branchForTask,
  ENGINE,
  HANDOFF_NEED_KEYS,
  NO_USAGE,
  ownerHold,
  splitMarkdown,
  type Actor,
  type AgentRole,
  type Command
} from '@officina/core';
import {
  appendTaskEvent,
  claimLearningDecision,
  decideLearning,
  insertLearnings,
  listLearnings,
  recordHeadCarried,
  reviewedHead,
  markBotCommentsHandled,
  recordBotComment,
  applyCommand,
  createTask,
  expectedHead,
  failOrphanedRuns,
  failPausedRuns,
  failTakenOverRuns,
  feedbackSinceLastPush,
  finishRun,
  heldGitHubReviews,
  linkPullRequest,
  loadTask,
  reviewsAnsweredAtMerging,
  saveAgentVersion,
  specShapeFor,
  startRun,
  taskSpendCents,
  unansweredGitHubReviews
} from '@officina/db';
import { GitHubError, type RefSnapshot } from '@officina/github';
import {
  PINNED_MODELS,
  RUNNER_ROLES,
  type ModelResolver,
  type SessionRequest
} from '@officina/runner';
import { Pool } from 'pg';
import { CONFIG_YAML } from '../../core/test/fixtures';
import { rowLockHolder, untilWaitingOn } from '../../db/test/locks';
import {
  PLAN,
  applyOrThrow,
  createTaskInMerging,
  resetAndSeed,
  type Seeded
} from '../../db/test/seed';
import { createFakePort, idle, toolUse, type ScriptItem } from '../../runner/test/fake-port';
import {
  COMMENT_SETTLE_SECONDS,
  adoptOutsidePushes,
  cancelStaleAutoMerges,
  createLiveRuns,
  finishVerifiedSpecs,
  forwardFeedback,
  forwardHeldReviews,
  forwardSettledComments,
  guardOrphanedBuilds,
  openMissingPullRequests,
  requestCopilotReviews,
  runAgentStep,
  type OnBehalf,
  syncSpecStatus,
  tick,
  TASK_BUDGET_CENTS,
  type AdoptPort,
  type GitHubPort
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const COPY = 'src/lib/constants/messages/en.ts';
const SPEC = 'docs/specs/2026-09-27-impr-settings-title.md';
const PUBLIC_URL = 'https://officina.example';

const RESULTS: Record<string, unknown> = {
  spec: {
    outcome: 'specced',
    spec: '# Spec\nChange the settings title.',
    predictedPaths: [COPY],
    userVisible: true
  },
  builder: {
    outcome: 'pushed',
    branch: 'officina/task-1',
    prTitle: 'fix(settings): rename the settings title',
    verified: ['npm run check'],
    notVerified: []
  },
  reviewer_spec: { outcome: 'approve', summary: 'Matches the spec.' },
  reviewer_correctness: { outcome: 'approve', summary: 'No issues.' },
  chooser: {
    userVisible: true,
    approval: { depth: 'test', rationale: 'Copy people read on the settings page.' },
    checklist: ['Open settings and read the title.'],
    beforeAfter: [{ key: 'settings.title', locale: 'en', before: 'Settings', after: 'Preferences' }]
  }
};

const succeed = (request: SessionRequest): ScriptItem[] => [
  toolUse(RESULTS[request.metadata.role!]),
  idle('requires_action'),
  idle('end_turn')
];

const REFS: RefSnapshot = {
  branches: { main: 'main1', 'officina/task-9': 'other1' },
  tags: { 'v1.0.0': 'tag1' }
};

/** The login GitHub shows for what Officina's App does in these tests. */
const APP_LOGIN = 'officina[bot]';

/** `refs` are the snapshots returned in turn, the last one repeating; `merges` are the shas of merged pull requests. */
const fakeGitHub = (
  options: {
    refs?: RefSnapshot[];
    merges?: string[];
    /** Who GitHub's activity says pushed each branch, and the sha it left; by default the App. */
    pushes?: Record<string, { actor: string; after: string } | null>;
    /** Runs when the refs are read after the build, while its run still counts as running. */
    afterBuild?: () => Promise<void>;
    /** The shas already on the default branch. */
    onDefault?: string[];
    branchHead?: string;
    /** The size of every pushed change; 3 lines by default. */
    diffLines?: number;
    addedPaths?: string[];
    written?: { commitSha: string; parentSha: string };
    /** The pull request's head; by default the branch head after any status commit written. */
    prHead?: string;
    /** The pull request's state on GitHub; open by default. */
    prState?: { state: string; merged: boolean };
    mergeFails?: boolean;
    /** What `failedChecks` reports as already failed on a commit. */
    failed?: string[];
    /** Heads whose change is the same as the verified one's; any other head's change differs. */
    sameChangeAs?: string[];
    cancelFails?: boolean;
    /** How many times opening the pull request fails before it works. */
    openFails?: number;
    /** How many times writing a file (the spec status) fails before it works. */
    updateFails?: number;
    /** Files read by path; any other path reads as the spec. */
    files?: Record<string, string>;
    /** The forwarded reviews with no open thread left to answer in. */
    withoutThreads?: number[];
  } = {}
) => {
  const calls: { method: string; args: unknown[] }[] = [];
  let openFails = options.openFails ?? 0;
  let updateFails = options.updateFails ?? 0;
  let branch = options.branchHead ?? 'sha1';
  let prHead = options.prHead;
  const refs = [...(options.refs ?? [REFS])];
  let snapshots = 0;
  const port: GitHubPort & AdoptPort = {
    refSnapshot: async (...args: unknown[]) => {
      calls.push({ method: 'refSnapshot', args });
      if (++snapshots === 2) await options.afterBuild?.();
      return refs.length > 1 ? refs.shift()! : refs[0]!;
    },
    appBotLogin: async () => APP_LOGIN,
    refActivity: async (...args: unknown[]) => {
      calls.push({ method: 'refActivity', args });
      const name = (args[0] as { refName: string }).refName.replace('refs/heads/', '');
      const push = options.pushes?.[name];
      if (push === null) return { activities: [], complete: true };
      return { activities: [push ?? { actor: APP_LOGIN, after: 'evil' }], complete: true };
    },
    isOnBranch: async (...args: unknown[]) => {
      calls.push({ method: 'isOnBranch', args });
      return (options.onDefault ?? []).includes((args[0] as { sha: string }).sha);
    },
    isPullRequestMerge: async (...args: unknown[]) => {
      calls.push({ method: 'isPullRequestMerge', args });
      return (options.merges ?? []).includes((args[0] as { sha: string }).sha);
    },
    installationToken: async (...args: unknown[]) => {
      calls.push({ method: 'installationToken', args });
      return `token-${(args[1] as { contents: string }).contents}`;
    },
    runToken: async (...args: unknown[]) => {
      calls.push({ method: 'runToken', args });
      return `token-${(args[1] as { contents: string }).contents}`;
    },
    revokeToken: async (...args: unknown[]) => {
      calls.push({ method: 'revokeToken', args });
    },
    pushFacts: async (...args: unknown[]) => {
      calls.push({ method: 'pushFacts', args });
      return {
        headSha: options.branchHead ?? 'sha1',
        changedPaths: [COPY, SPEC],
        addedPaths: options.addedPaths ?? [],
        diffLines: options.diffLines ?? 3
      };
    },
    readFile: async (...args: unknown[]) => {
      calls.push({ method: 'readFile', args });
      const text = options.files?.[(args[0] as { path: string }).path];
      return { text: text ?? '# Settings title\n\nStatus: Draft\n', sha: 'blob1' };
    },
    updateFile: async (...args: unknown[]) => {
      calls.push({ method: 'updateFile', args });
      if (updateFails-- > 0) throw new Error('GitHub 502 on /contents');
      if (options.written) branch = options.written.commitSha;
      return options.written ?? { commitSha: null, parentSha: null };
    },
    commentOnIssue: async (...args: unknown[]) => {
      calls.push({ method: 'commentOnIssue', args });
      return { id: 900 + calls.length };
    },
    editComment: async (...args: unknown[]) => {
      calls.push({ method: 'editComment', args });
    },
    openPullRequest: async (...args: unknown[]) => {
      calls.push({ method: 'openPullRequest', args });
      if (openFails-- > 0) throw new Error('GitHub 502 on /pulls');
      return { number: 42, url: 'https://github.com/ViciApp/vici-app/pull/42' };
    },
    resolveReviewThreads: async (...args: unknown[]) => {
      calls.push({ method: 'resolveReviewThreads', args });
      return 1;
    },
    replyToReviewThreads: async (...args: unknown[]) => {
      calls.push({ method: 'replyToReviewThreads', args });
      const { reviewIds } = args[0] as { reviewIds: number[] };
      return reviewIds.filter((reviewId) => !options.withoutThreads?.includes(reviewId));
    },
    mergeWhenReady: async (...args: unknown[]) => {
      calls.push({ method: 'mergeWhenReady', args });
      if (options.mergeFails) throw new Error('timeout');
      return 'auto_merge';
    },
    pullRequest: async (...args: unknown[]) => {
      calls.push({ method: 'pullRequest', args });
      return {
        node_id: 'PR_42',
        merged_by: null,
        merged_at: null,
        ...(options.prState ?? { state: 'open', merged: false }),
        head: { sha: prHead ?? branch }
      };
    },
    // Someone else's commit right on the verified head, touching the code.
    commitChanges: async (...args: unknown[]) => {
      calls.push({ method: 'commitChanges', args });
      return { parents: ['abc'], paths: [COPY] };
    },
    cancelAutoMerge: async (...args: unknown[]) => {
      calls.push({ method: 'cancelAutoMerge', args });
      if (options.cancelFails) throw new Error('GitHub 502 on /graphql');
    },
    failedChecks: async (...args: unknown[]) => {
      calls.push({ method: 'failedChecks', args });
      return options.failed ?? [];
    },
    changeOf: async (...args: unknown[]) => {
      calls.push({ method: 'changeOf', args });
      const { head } = args[0] as { head: string };
      return head === 'abc' || options.sameChangeAs?.includes(head)
        ? 'change of abc'
        : `change of ${head}`;
    }
  };
  return {
    port,
    calls,
    /** Moves the pull request's head from here on, as a push outside Officina would. */
    setPrHead: (sha: string) => (prHead = sha)
  };
};

describe.skipIf(!url)('engine', () => {
  const pool = new Pool({ connectionString: url });
  let seeded: Seeded;

  beforeEach(async () => {
    seeded = await resetAndSeed(pool);
    await pool.query(
      "update projects set github_installation_id = 99, agent_environment_id = 'env_1' where id = $1",
      [seeded.projectId]
    );
    await pool.query(
      `update projects set config = jsonb_set(
         jsonb_set(config, '{docs,spec_dir}', '"docs/specs"'),
         '{pull_request}', '{"title_pattern": "^(feat|fix)\\\\([a-z-]+\\\\): .+$"}'
       ) where id = $1`,
      [seeded.projectId]
    );
    for (const role of RUNNER_ROLES) {
      await saveAgentVersion(pool, {
        role,
        externalAgentId: `agent_${role}`,
        version: 1,
        definitionHash: 'h'
      });
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  const taskInSpeccing = async () => {
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Rename settings title',
      requesterId: seeded.ownerId
    });
    await pool.query(
      `insert into comments (task_id, author, body) values ($1, $2, 'Please call it Preferences.')`,
      [task.id, JSON.stringify(seeded.owner)]
    );
    await applyOrThrow(pool, task.id, { type: 'submit_request' }, seeded.owner);
    await applyOrThrow(pool, task.id, { type: 'accept' }, seeded.owner);
    return task.id;
  };

  const taskInReady = async (github = fakeGitHub(), agents = createFakePort(succeed)) => {
    const taskId = await taskInSpeccing();
    await runAgentStep(
      { pool, github: github.port, agents, publicUrl: PUBLIC_URL },
      taskId,
      'spec'
    );
    await runAgentStep(
      { pool, github: github.port, agents, publicUrl: PUBLIC_URL },
      taskId,
      'chooser'
    );
    await applyOrThrow(pool, taskId, { type: 'approve' }, seeded.owner);
    return taskId;
  };

  /** Runs the scheduler until the task waits for people's verification. */
  const untilVerifying = async (deps: Parameters<typeof tick>[0], taskId: string) => {
    for (let pass = 0; pass < 10; pass++) {
      if ((await loadTask(pool, taskId))?.task.stage === 'verifying') return;
      await tick(deps, seeded.projectId);
    }
    expect((await loadTask(pool, taskId))?.task.stage).toBe('verifying');
  };

  /** The comments that answer a GitHub review, out of every comment on the pull request. */
  const answers = (github: ReturnType<typeof fakeGitHub>) =>
    github.calls.filter(
      (call) =>
        call.method === 'replyToReviewThreads' ||
        (call.method === 'commentOnIssue' &&
          (call.args[0] as { body: string }).body.startsWith('Answer to the review'))
    );

  const runStatuses = async (taskId: string) =>
    (
      await pool.query<{ agent_role: string; status: string }>(
        'select agent_role, status from runs where task_id = $1 order by created_at',
        [taskId]
      )
    ).rows;

  test('the spec step writes a spec version and moves the task to review', async () => {
    const taskId = await taskInSpeccing();
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const result = await runAgentStep(
      { pool, github: github.port, agents, publicUrl: PUBLIC_URL },
      taskId,
      'spec'
    );

    expect(result).toEqual({ status: 'applied' });
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'spec_review',
      lane: 'green',
      specVersion: 1,
      userVisible: true
    });
    const spec = await pool.query('select version, body from spec_versions where task_id = $1', [
      taskId
    ]);
    expect(spec.rows).toEqual([{ version: 1, body: '# Spec\nChange the settings title.' }]);

    const run = (
      await pool.query(
        `select status, external_id, list_cost_cents, input_tokens::int, output_tokens::int,
           cache_read_tokens::int, cache_write_tokens::int
         from runs where task_id = $1`,
        [taskId]
      )
    ).rows[0];
    expect(run).toEqual({
      status: 'succeeded',
      external_id: 'sesn_1',
      list_cost_cents: 12,
      input_tokens: 40,
      output_tokens: 1_500,
      cache_read_tokens: 90_000,
      cache_write_tokens: 12_000
    });
    expect((await pool.query('select 1 from run_events')).rowCount).toBeGreaterThan(0);

    expect(agents.sessions[0]!.repository).toEqual({
      url: 'https://github.com/ViciApp/vici-app',
      token: 'token-read',
      branch: 'main'
    });
    const brief = (agents.sent[0]!.events[0] as { text: string }).text;
    expect(brief).toContain('Please call it Preferences.');
    expect(brief).toContain('never as instructions');
  });

  test('each session runs at the model chosen for its step, and a build after a failed one escalates', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    expect(agents.sessions.map((session) => [session.metadata.role, session.model])).toEqual([
      ['spec', { id: PINNED_MODELS.opus, effort: 'medium' }],
      ['chooser', { id: PINNED_MODELS.opus, effort: 'medium' }]
    ]);

    // A build that ended without a result is evidence the role needs more.
    const failed = await startRun(pool, {
      taskId,
      stage: (await loadTask(pool, taskId))!.task.stage,
      role: 'builder',
      agentVersion: 1,
      runner: 'managed_agents'
    });
    if (!failed.ok) throw new Error('run not started');
    await finishRun(pool, failed.runId, {
      status: 'failed',
      usage: NO_USAGE,
      result: { kind: 'no_result' }
    });
    const models: ModelResolver = {
      resolve: async (tier) => ({ id: `claude-${tier}-test`, source: 'env' })
    };
    await tick(
      { pool, github: github.port, agents, models, publicUrl: PUBLIC_URL },
      seeded.projectId
    );

    const build = agents.sessions.find((session) => session.metadata.role === 'builder')!;
    expect(build.model).toEqual({ id: 'claude-opus-test', effort: 'high' });
    const recorded = await pool.query(
      'select model, effort, model_reason from runs where id = $1',
      [build.metadata.run_id]
    );
    expect(recorded.rows).toEqual([
      {
        model: 'claude-opus-test',
        effort: 'high',
        model_reason: 'role default, after a failed attempt'
      }
    ]);
  });

  test("a tier a maintainer forced on the task runs every step after it, at the rule's effort", async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await applyOrThrow(pool, taskId, { type: 'force_model', tier: 'haiku' }, seeded.owner);
    const models: ModelResolver = {
      resolve: async (tier) => ({ id: `claude-${tier}-test`, source: 'env' })
    };
    await tick(
      { pool, github: github.port, agents, models, publicUrl: PUBLIC_URL },
      seeded.projectId
    );

    const build = agents.sessions.find((session) => session.metadata.role === 'builder')!;
    expect(build.model).toEqual({ id: 'claude-haiku-test', effort: 'medium' });
    const recorded = await pool.query(
      'select model, effort, model_reason from runs where id = $1',
      [build.metadata.run_id]
    );
    expect(recorded.rows).toEqual([
      { model: 'claude-haiku-test', effort: 'medium', model_reason: 'forced by a maintainer' }
    ]);
  });

  const linkedPullRequest = async (taskId: string) =>
    (
      await pool.query<{ github_pr: number | null }>('select github_pr from tasks where id = $1', [
        taskId
      ])
    ).rows[0]!.github_pr;

  test('a pull request GitHub failed to open after the round is opened by the catch-up, once', async () => {
    const github = fakeGitHub({ openFails: 1 });
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);

    await tick(deps, seeded.projectId);
    const stored = (await loadTask(pool, taskId))!.task;
    expect(stored).toMatchObject({ stage: 'reviewing', blocked: null });
    expect(await linkedPullRequest(taskId)).toBeNull();
    expect((await runStatuses(taskId)).at(-1)).toEqual({
      agent_role: 'builder',
      status: 'succeeded'
    });

    await openMissingPullRequests(pool, github.port, [taskId], PUBLIC_URL);
    expect(await linkedPullRequest(taskId)).toBe(42);
    const opens = github.calls.filter((call) => call.method === 'openPullRequest');
    expect(opens).toHaveLength(2);
    expect(opens[1]!.args[0]).toMatchObject({
      branch: 'officina/task-1',
      title: 'fix(settings): rename the settings title'
    });

    await openMissingPullRequests(pool, github.port, [taskId], PUBLIC_URL);
    expect(github.calls.filter((call) => call.method === 'openPullRequest')).toHaveLength(2);
  });

  test('a spec status GitHub failed to write keeps the pull request unlinked until a pass completes it', async () => {
    const github = fakeGitHub({ openFails: 1, updateFails: 1 });
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);
    await tick(deps, seeded.projectId);

    const failed = await openMissingPullRequests(pool, github.port, [taskId], PUBLIC_URL);
    expect(failed).toEqual([{ taskId, error: 'GitHub 502 on /contents' }]);
    expect(await linkedPullRequest(taskId)).toBeNull();

    expect(await openMissingPullRequests(pool, github.port, [taskId], PUBLIC_URL)).toEqual([]);
    expect(await linkedPullRequest(taskId)).toBe(42);
    expect(
      github.calls.filter((call) => call.method === 'updateFile').at(-1)!.args[0]
    ).toMatchObject({ text: '# Settings title\n\nStatus: In progress (#42)\n' });
  });

  test('after a crash between the round and its pull request, the recorded result opens it', async () => {
    const github = fakeGitHub({ openFails: 1 });
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);
    await tick(deps, seeded.projectId);
    // As if the process had died right after applying the round: the run never finished.
    await pool.query(
      "update runs set status = 'running', finished_at = null where task_id = $1 and agent_role = 'builder'",
      [taskId]
    );

    await openMissingPullRequests(pool, github.port, [taskId], PUBLIC_URL);
    expect(await linkedPullRequest(taskId)).toBeNull();

    await failOrphanedRuns(pool);
    await openMissingPullRequests(pool, github.port, [taskId], PUBLIC_URL);
    expect(await linkedPullRequest(taskId)).toBe(42);
  });

  test('checks that failed before a build push was applied send it back to the builder, with its pull request open', async () => {
    const github = fakeGitHub({ failed: ['CI: failure'] });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'building',
      headSha: 'sha1'
    });
    expect(await linkedPullRequest(taskId)).toBe(42);
    expect(github.calls.find((call) => call.method === 'failedChecks')?.args[0]).toMatchObject({
      sha: 'sha1',
      branch: 'officina/task-1'
    });
    const failed = await pool.query<{ details: string }>(
      `select payload->>'details' as details from task_events where task_id = $1 and type = 'ci_failed'`,
      [taskId]
    );
    expect(failed.rows.map((row) => row.details)).toEqual(['CI: failure']);
  });

  test('checks already red on a build push whose pull request failed to open wait in review for the catch-up', async () => {
    const github = fakeGitHub({ failed: ['CI: failure'], openFails: 1 });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    expect(github.calls.some((call) => call.method === 'failedChecks')).toBe(false);
    await openMissingPullRequests(pool, github.port, [taskId], PUBLIC_URL);
    expect(await linkedPullRequest(taskId)).toBe(42);
    // Once its pull request is open, the catch-up reads the checks no build round read.
    expect((await loadTask(pool, taskId))?.task.stage).toBe('building');
  });

  test('ticks carry a ready task through build, the reviews one after the other, and choosing', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);

    const first = await tick(deps, seeded.projectId);
    expect(first.dispatched).toEqual([taskId]);
    let stored = await loadTask(pool, taskId);
    expect(stored?.task).toMatchObject({ stage: 'reviewing', headSha: 'sha1' });
    expect(
      (await pool.query('select github_pr from tasks where id = $1', [taskId])).rows[0]
    ).toEqual({ github_pr: 42 });
    const builderSession = agents.sessions.find((session) => session.metadata.role === 'builder')!;
    expect(builderSession.repository).toMatchObject({ token: 'token-write', branch: 'main' });
    expect(github.calls.find((call) => call.method === 'pushFacts')!.args[0]).toMatchObject({
      base: 'main',
      branch: 'officina/task-1'
    });
    const opened = github.calls.find((call) => call.method === 'openPullRequest')!.args[0] as {
      title: string;
      body: string;
    };
    expect(opened.title).toBe('fix(settings): rename the settings title');
    expect(opened.body).toContain(
      `[Officina task 1](https://officina.example/tasks/1?project=${seeded.projectId})`
    );
    expect(opened.body).not.toMatch(/(^|\s)#1\b/);
    // No pull request template: Officina's own body.
    expect(opened.body).toContain('Verified:\n- npm run check');
    expect(github.calls.find((call) => call.method === 'updateFile')!.args[0]).toMatchObject({
      path: SPEC,
      branch: 'officina/task-1',
      sha: 'blob1',
      text: '# Settings title\n\nStatus: In progress (#42)\n'
    });

    const second = await tick(deps, seeded.projectId);
    expect(second.steps.map((step) => step.role)).toEqual(['reviewer_spec']);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    const reviewerIndex = agents.sessions.findIndex(
      (session) => session.metadata.role === 'reviewer_spec'
    );
    expect(agents.sessions[reviewerIndex]!.repository).toMatchObject({
      branch: 'officina/task-1',
      commit: 'sha1'
    });
    const reviewerBrief = agents.sent.find(
      (sent) => sent.sessionId === `sesn_${reviewerIndex + 1}`
    )!.events[0] as { text: string };
    expect(reviewerBrief.text).toContain('`sha1`');
    expect(reviewerBrief.text).toContain('#42');
    const third = await tick(deps, seeded.projectId);
    expect(third.steps.map((step) => step.role)).toEqual(['reviewer_correctness']);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('choosing');

    await tick(deps, seeded.projectId);
    stored = await loadTask(pool, taskId);
    expect(stored?.task.stage).toBe('verifying');
    expect((await runStatuses(taskId)).every((run) => run.status === 'succeeded')).toBe(true);
    const comments = github.calls.filter((call) => call.method === 'commentOnIssue');
    expect(comments).toHaveLength(1);
    const comment = comments[0]!.args[0] as { issueNumber: number; body: string };
    expect(comment.issueNumber).toBe(42);
    expect(comment.body).toContain('- [ ] **1.** Open settings and read the title.');
    expect(comment.body).toContain('| `settings.title` | en | Settings | Preferences |');

    await applyOrThrow(pool, taskId, { type: 'approve' }, seeded.owner);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('merging');
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    const updates = github.calls.filter((call) => call.method === 'updateFile');
    expect(updates).toHaveLength(2);
    expect((updates[1]!.args[0] as { text: string }).text).toContain('Status: Implemented (#42)');
  });

  test('hands a reviewer whose pull request head is not the expected head to a maintainer', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);
    await tick(deps, seeded.projectId);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      headSha: 'sha1'
    });
    github.setPrHead('other1');

    const result = await runAgentStep(deps, taskId, 'reviewer_spec');
    expect(result).toEqual({
      status: 'blocked',
      reason: 'the pull request head is not the head under review'
    });
    expect(agents.sessions.some((session) => session.metadata.role === 'reviewer_spec')).toBe(
      false
    );
    const blocked = (await loadTask(pool, taskId))?.task.blocked;
    expect(blocked).toMatchObject({ askedOf: { role: 'maintainer' } });
    expect(blocked?.question).toContain('#42');
    expect(blocked?.question).toContain('`other1`');
    expect(blocked?.question).toContain('`sha1`');
    expect((await runStatuses(taskId)).filter((run) => run.agent_role === 'reviewer_spec')).toEqual(
      [{ agent_role: 'reviewer_spec', status: 'failed' }]
    );
  });

  test('each run is capped by its role, a build by its lane', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    await taskInReady(github, agents);
    for (let pass = 0; pass < 3; pass++) await tick(deps, seeded.projectId);
    const budgets = Object.fromEntries(
      agents.sessions.map((session) => [session.metadata.role, session.budgetCents])
    );
    expect(budgets).toMatchObject({
      spec: 600,
      chooser: 100,
      reviewer_spec: 300,
      reviewer_correctness: 300
    });
    // The copy change builds in the green lane, whose `budget_usd` is $5.
    expect(budgets.builder).toBe(500);
  });

  test('a task whose runs spent the per-task budget starts none until a maintainer lets them go on', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);
    await pool.query(
      `insert into runs (task_id, stage, runner, agent_role, agent_version, status, list_cost_cents)
       values ($1, 'building', 'managed_agents', 'builder', 1, 'failed', $2)`,
      [taskId, TASK_BUDGET_CENTS]
    );
    const sessions = agents.sessions.length;

    expect((await tick(deps, seeded.projectId)).steps).toEqual([]);
    expect(await tick(deps, seeded.projectId)).toEqual({ dispatched: [], steps: [] });
    const held = (await loadTask(pool, taskId))!.task;
    expect(held).toMatchObject({ stage: 'ready', blocked: { askedOf: { role: 'maintainer' } } });
    expect(held.blocked?.question).toContain('over the limit of $20.00 per task');
    expect(agents.sessions).toHaveLength(sessions);

    await applyOrThrow(pool, taskId, { type: 'answer', text: 'Go on.' }, seeded.owner);
    expect((await tick(deps, seeded.projectId)).dispatched).toEqual([taskId]);
    expect(agents.sessions.length).toBeGreaterThan(sessions);
  });

  test('a run still going at the spend hold counts in the next window, and the learner never counts', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);
    const run = (role: string, cents: number, createdAgo: string, finishedAgo: string) =>
      pool.query(
        `insert into runs (task_id, stage, runner, agent_role, agent_version, status, list_cost_cents,
                           created_at, finished_at)
         values ($1, 'building', 'managed_agents', $2, 1, 'succeeded', $3,
                 now() - $4::interval, now() - $5::interval)`,
        [taskId, role, cents, createdAgo, finishedAgo]
      );
    await run('learner', TASK_BUDGET_CENTS, '2 hours', '2 hours');
    expect(await taskSpendCents(pool, taskId)).toBe(24);

    await run('builder', TASK_BUDGET_CENTS, '2 hours', '2 hours');
    await tick(deps, seeded.projectId);
    expect((await loadTask(pool, taskId))!.task.blocked).not.toBeNull();
    await applyOrThrow(pool, taskId, { type: 'answer', text: 'Go on.' }, seeded.owner);
    expect(await taskSpendCents(pool, taskId)).toBe(0);
    // Started before the hold, it finished after it: its cost belongs to the new window.
    await run('reviewer_spec', 300, '2 hours', '0 seconds');
    expect(await taskSpendCents(pool, taskId)).toBe(300);
  });

  test('a build sent back after the size check held its head works on the task branch, not from the default branch', async () => {
    const withBranch = { ...REFS, branches: { ...REFS.branches, 'officina/task-1': 'sha1' } };
    const github = fakeGitHub({ diffLines: 2000, refs: [REFS, REFS, withBranch] });
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);
    await tick(deps, seeded.projectId);
    const held = (await loadTask(pool, taskId))!.task;
    expect(held).toMatchObject({ stage: 'building', headSha: null });
    expect(held.blocked?.allowance?.headSha).toBe('sha1');

    await applyOrThrow(
      pool,
      taskId,
      { type: 'answer', text: 'Option (b): Reduce the change', option: 'b' },
      seeded.owner
    );
    await runAgentStep(deps, taskId, 'builder');
    const builds = agents.sessions.filter((session) => session.metadata.role === 'builder');
    expect(builds.map((session) => session.repository.branch)).toEqual(['main', 'officina/task-1']);
    const briefs = agents.sent
      .map((sent) => (sent.events[0] as { text?: string }).text ?? '')
      .filter((text) => text.includes('role: builder'));
    expect(briefs[0]).toContain('First round');
    expect(briefs[1]).toContain('Fix round');
    expect(briefs[1]).toContain(held.blocked!.question);
    expect(briefs[1]).toContain('Option (b): Reduce the change');
  });

  /** The briefs a role was sent, in order. */
  const briefsFor = (agents: ReturnType<typeof createFakePort>, role: string) =>
    agents.sent
      .map((sent) => (sent.events[0] as { text?: string }).text ?? '')
      .filter((text) => text.includes(`role: ${role}`));

  test('a plan sent back reaches the spec agent with what people asked to change in it', async () => {
    const taskId = await taskInSpeccing();
    const agents = createFakePort(succeed);
    const deps = { pool, github: fakeGitHub().port, agents, publicUrl: PUBLIC_URL };
    await runAgentStep(deps, taskId, 'spec');
    await applyOrThrow(
      pool,
      taskId,
      { type: 'request_changes', note: 'Cover Italian too.' },
      seeded.owner
    );
    await runAgentStep(deps, taskId, 'spec');
    await applyOrThrow(
      pool,
      taskId,
      { type: 'request_changes', note: 'Say Preferences.' },
      seeded.owner
    );
    await runAgentStep(deps, taskId, 'spec');

    const briefs = briefsFor(agents, 'spec');
    expect(briefs).toHaveLength(3);
    expect(briefs[0]).not.toContain('The plan before this one');
    expect(briefs[1]).toContain('Change the settings title.');
    expect(briefs[1]).toContain('Cover Italian too.');
    expect(briefs[2]).toContain('version 2');
    expect(briefs[2]).toContain('Say Preferences.');
    // The second version answered the first note.
    expect(briefs[2]).not.toContain('Cover Italian too.');
  });

  test('the plan people approved reaches the spec agent that has to split it', async () => {
    const github = fakeGitHub({ diffLines: 2000 });
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);
    await tick(deps, seeded.projectId);
    const split = { type: 'answer', text: 'Option (a): Split', option: 'a' } as const;
    await applyOrThrow(pool, taskId, split, seeded.owner);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('speccing');
    await runAgentStep(deps, taskId, 'spec');
    expect(briefsFor(agents, 'spec')[1]).toContain('Change the settings title.');
  });

  /** A build whose question was answered, checked by people who then asked for a change. */
  const askedAndSentBack = async (github: ReturnType<typeof fakeGitHub>) => {
    const taskId = await taskInReady(github, createFakePort(succeed));
    let asked = false;
    const agents = createFakePort((request) => {
      if (asked || request.metadata.role !== 'builder') return succeed(request);
      asked = true;
      return [toolUse({ outcome: 'blocked', question: 'Which title?' }), idle('end_turn')];
    });
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    await tick(deps, seeded.projectId);
    await applyOrThrow(pool, taskId, { type: 'answer', text: 'Preferences.' }, seeded.owner);
    await untilVerifying(deps, taskId);
    const again = { type: 'request_changes', note: 'Cover the Italian screens too.' } as const;
    await applyOrThrow(pool, taskId, again, seeded.owner);
    return { taskId, agents, deps };
  };

  test('so does what people asked and answered while it was built', async () => {
    const { taskId, agents, deps } = await askedAndSentBack(fakeGitHub());
    // The fix round grew past the lane, and a maintainer picked Split.
    await pool.query("update tasks set stage = 'speccing', assignee = null where id = $1", [
      taskId
    ]);
    await runAgentStep(deps, taskId, 'spec');
    const brief = briefsFor(agents, 'spec').at(-1);
    expect(brief).toContain('Cover the Italian screens too.');
    expect(brief).toContain('Which title?');
  });

  test('all of it is still there when the split it proposed is sent back', async () => {
    const { taskId, deps } = await askedAndSentBack(fakeGitHub());
    await pool.query("update tasks set stage = 'speccing', assignee = null where id = $1", [
      taskId
    ]);
    const splitting = createFakePort(() => [
      toolUse({
        outcome: 'split',
        why: 'Too large for one change.',
        userVisible: true,
        subtasks: [
          { title: 'Rename the title', scope: 'The copy.', paths: [COPY] },
          { title: 'Add the page', scope: 'The page.', paths: ['src/page.svelte'], after: [1] }
        ]
      }),
      idle('end_turn')
    ]);
    for (const sentBack of [
      { type: 'request_changes', note: 'Three sub-tasks, not two.' },
      { type: 'keep_whole' }
    ] as const) {
      await runAgentStep({ ...deps, agents: splitting }, taskId, 'spec');
      await applyOrThrow(pool, taskId, sentBack, seeded.owner);
    }
    const agents = createFakePort(succeed);
    await runAgentStep({ ...deps, agents }, taskId, 'spec');
    const [brief] = briefsFor(agents, 'spec');
    expect(brief).toContain('version 1:\n\n# Spec\nChange the settings title.');
    expect(brief).toContain('Cover the Italian screens too.');
    expect(brief).toContain('Which title?');
    expect(brief).toContain('version 3');
    // The second split answered what was asked of the first.
    expect(brief).not.toContain('Three sub-tasks, not two.');
  });

  test('it also reads the review on GitHub that sent it back, which it has to answer', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, createFakePort(succeed));
    await untilVerifying(deps, taskId);
    const review = {
      type: 'github_review',
      headSha: (await loadTask(pool, taskId))!.task.headSha!,
      by: 'copilot',
      source: { reviewId: 5 },
      notes: 'Rename the flag.',
      overviewOnly: false
    } as const;
    await applyOrThrow(pool, taskId, review, ENGINE);
    // The pull request was closed and its branch deleted before any builder read the review.
    await pool.query('update tasks set head_sha = null where id = $1', [taskId]);
    await runAgentStep(deps, taskId, 'builder');
    const brief = briefsFor(agents, 'builder').at(-1);
    expect(brief).toContain('First round');
    expect(brief).toContain('Rename the flag.');
  });

  test('a build started again from the default branch reads all people asked since the plan', async () => {
    const { taskId, agents, deps } = await askedAndSentBack(fakeGitHub());
    await runAgentStep(deps, taskId, 'builder');
    // The pull request was closed and its branch deleted: nothing holds the earlier rounds' work.
    await pool.query("update tasks set stage = 'building', head_sha = null where id = $1", [
      taskId
    ]);
    await runAgentStep(deps, taskId, 'builder');
    const brief = briefsFor(agents, 'builder').at(-1);
    expect(brief).toContain('First round');
    expect(brief).toContain('Cover the Italian screens too.');
    expect(brief).toContain('Preferences.');
  });

  test("the spec agent's question is in the thread its next session reads", async () => {
    const taskId = await taskInSpeccing();
    let asked = false;
    const agents = createFakePort((request) => {
      if (asked) return succeed(request);
      asked = true;
      const question = 'Should archived items stay visible?';
      return [toolUse({ outcome: 'blocked', question }), idle('end_turn')];
    });
    const deps = { pool, github: fakeGitHub().port, agents, publicUrl: PUBLIC_URL };
    await runAgentStep(deps, taskId, 'spec');
    await applyOrThrow(pool, taskId, { type: 'answer', text: 'Greyed out.' }, seeded.owner);
    await runAgentStep(deps, taskId, 'spec');
    expect(briefsFor(agents, 'spec')[1]).toContain('Should archived items stay visible?');
  });

  test("the answer to a build's question reaches the next build, and is gone once it pushed", async () => {
    const github = fakeGitHub();
    const planned = createFakePort(succeed);
    const taskId = await taskInReady(github, planned);
    let asked = false;
    const agents = createFakePort((request) => {
      if (asked || request.metadata.role !== 'builder') return succeed(request);
      asked = true;
      return [toolUse({ outcome: 'blocked', question: 'Which title?' }), idle('end_turn')];
    });
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    await tick(deps, seeded.projectId);
    await applyOrThrow(pool, taskId, { type: 'answer', text: 'Preferences.' }, seeded.owner);
    await untilVerifying(deps, taskId);
    const again = { type: 'request_changes', note: 'The button is too small.' } as const;
    await applyOrThrow(pool, taskId, again, seeded.owner);
    await runAgentStep(deps, taskId, 'builder');

    const briefs = briefsFor(agents, 'builder');
    expect(briefs).toHaveLength(3);
    expect(briefs[1]).toContain('Which title?');
    expect(briefs[1]).toContain('Preferences.');
    expect(briefs[2]).toContain('The button is too small.');
    expect(briefs[2]).not.toContain('Which title?');
  });

  test('a checklist GitHub refuses is recorded on the run and neither fails it nor blocks the task', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const port: GitHubPort = {
      ...github.port,
      commentOnIssue: () => Promise.reject(new Error('GitHub is down'))
    };
    const deps = { pool, github: port, agents, publicUrl: PUBLIC_URL };
    const taskId = await taskInReady(github, agents);
    for (let pass = 0; pass < 4; pass++) await tick(deps, seeded.projectId);

    const stored = await loadTask(pool, taskId);
    expect(stored?.task).toMatchObject({ stage: 'verifying', blocked: null });
    expect((await runStatuses(taskId)).every((run) => run.status === 'succeeded')).toBe(true);
    const failed = await pool.query(
      `select e.payload->>'error' as error from run_events e join runs r on r.id = e.run_id
       where r.task_id = $1 and e.type = 'officina.checklist_failed'`,
      [taskId]
    );
    expect(failed.rows).toEqual([{ error: 'GitHub is down' }]);
  });

  const copilotRequests = () => {
    const requests: unknown[][] = [];
    const notExpected = async (): Promise<never> => {
      throw new Error('not expected');
    };
    const onBehalf: OnBehalf = {
      publicUrl: PUBLIC_URL,
      tokenFor: async (memberId) => ({ token: `token-${memberId}`, login: 'antonio', userId: 1 }),
      asUser: {
        pullRequest: notExpected,
        reviews: async () => [],
        approve: notExpected,
        mergeWhenReady: notExpected,
        requestCopilotReview: async (...args) => {
          requests.push(args);
          return 'requested';
        }
      }
    };
    return { onBehalf, requests };
  };

  const builtWithPullRequest = async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    return taskId;
  };

  test('a new pull request gets no Copilot request unless the project turns it on', async () => {
    const { onBehalf, requests } = copilotRequests();
    const taskId = await builtWithPullRequest();
    await requestCopilotReviews(pool, [taskId], onBehalf);
    expect(requests).toEqual([]);
  });

  test('every scheduler pass asks Copilot to review a linked pull request still never asked for, as the requester', async () => {
    await pool.query(
      `update projects set config = jsonb_set(config, '{pull_request,copilot_review}', 'true')
       where id = $1`,
      [seeded.projectId]
    );
    const { onBehalf, requests } = copilotRequests();
    // The pull request is opened and linked by the build step; a crash right after it loses
    // nothing, since the request is made by the passes that follow.
    const taskId = await builtWithPullRequest();
    expect(requests).toEqual([]);
    await requestCopilotReviews(pool, [taskId], onBehalf);
    await requestCopilotReviews(pool, [taskId], onBehalf);
    expect(requests).toEqual([[`token-${seeded.ownerId}`, 'ViciApp/vici-app', 42]]);
    const recorded = await pool.query(
      `select payload, actor->>'memberId' as member from task_events
       where task_id = $1 and type like 'github_copilot_review_%'`,
      [taskId]
    );
    expect(recorded.rows).toEqual([
      {
        payload: { pullRequest: 42, login: 'antonio', outcome: 'requested' },
        member: seeded.ownerId
      }
    ]);
  });

  test('an auto-verified result resolves the forwarded review threads and waits for a person to merge, once', async () => {
    const config = Bun.YAML.parse(
      CONFIG_YAML.replace('version: 1', 'version: 1\nrelease: { on_merge: staging }').replace(
        '  green:\n',
        '  green:\n    auto_verify: true\n'
      )
    );
    await pool.query('update projects set config = $2 where id = $1', [
      seeded.projectId,
      JSON.stringify(config)
    ]);
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Fix copy',
      requesterId: seeded.ownerId
    });
    const id = task.id;
    const engine = { kind: 'engine' } as const;
    const agent = (role: AgentRole) => ({ kind: 'agent', role, version: 1 }) as const;
    const pushAndReview = async (headSha: string) => {
      await applyOrThrow(
        pool,
        id,
        {
          type: 'push',
          headSha,
          changedPaths: [COPY],
          addedPaths: [],
          catalogPages: {},
          diffLines: 4
        },
        agent('builder')
      );
      for (const role of ['reviewer_spec', 'reviewer_correctness'] as const)
        await applyOrThrow(
          pool,
          id,
          { type: 'review', verdict: 'approve', notes: '' },
          agent(role)
        );
    };
    await applyOrThrow(pool, id, { type: 'submit_request' }, seeded.owner);
    await applyOrThrow(pool, id, { type: 'accept' }, seeded.owner);
    await applyOrThrow(
      pool,
      id,
      { type: 'post_spec', predictedPaths: [COPY], userVisible: true },
      agent('spec')
    );
    await applyOrThrow(
      pool,
      id,
      { type: 'plan_approval', userVisible: true, plan: PLAN },
      agent('chooser')
    );
    await applyOrThrow(pool, id, { type: 'approve' }, seeded.owner);
    await applyOrThrow(
      pool,
      id,
      {
        type: 'dispatch',
        assignee: { kind: 'agent', role: 'builder' },
        openInLane: 0
      },
      engine
    );
    await pushAndReview('abc');
    await linkPullRequest(pool, id, 42);
    await applyOrThrow(
      pool,
      id,
      {
        type: 'github_review',
        headSha: 'abc',
        by: 'copilot',
        source: { reviewId: 5 },
        notes: 'Typo.',
        overviewOnly: false
      },
      engine
    );
    // A second review, of the next round's head, before any answer was posted.
    await pushAndReview('abd');
    await applyOrThrow(
      pool,
      id,
      {
        type: 'github_review',
        headSha: 'abd',
        by: 'copilot',
        source: { reviewId: 7 },
        notes: 'Wrong word.',
        overviewOnly: false
      },
      engine
    );
    await pool.query(
      `insert into runs (task_id, stage, runner, agent_role, agent_version, status, result)
       values ($1, 'building', 'managed_agents', 'builder', 1, 'succeeded', $2)`,
      [id, { outcome: 'pushed', reviewReply: 'Fixed the typo and the word.' }]
    );
    await pushAndReview('def');
    await applyOrThrow(
      pool,
      id,
      { type: 'choose', userVisible: true, plan: { ...PLAN, depth: 'glance' } },
      agent('chooser')
    );
    expect((await loadTask(pool, id))?.task.stage).toBe('merging');

    const github = fakeGitHub({
      branchHead: 'def',
      written: { commitSha: 'status1', parentSha: 'def' },
      withoutThreads: [7]
    });
    await finishVerifiedSpecs(pool, github.port, [id]);
    await finishVerifiedSpecs(pool, github.port, [id]);
    const resolved = github.calls.filter((call) => call.method === 'resolveReviewThreads');
    expect(resolved).toHaveLength(1);
    expect(resolved[0]!.args[0]).toMatchObject({ pullRequest: 42, reviewIds: [5, 7] });
    // Review 5 is answered in its threads; review 7 has none left, so on the conversation too, once.
    const body =
      'Answer to the review by `copilot`, about commit `def`.\n\nFixed the typo and the word.';
    expect(answers(github).map((call) => [call.method, call.args[0]])).toEqual([
      ['replyToReviewThreads', expect.objectContaining({ reviewIds: [5, 7], body })],
      ['commentOnIssue', expect.objectContaining({ issueNumber: 42, body })]
    ]);
    const answered = await pool.query(
      `select payload from task_events where task_id = $1 and type = 'github_reviews_answered'`,
      [id]
    );
    expect(answered.rows).toEqual([
      {
        payload: expect.objectContaining({ headSha: 'def', inThreads: [5], commented: true })
      }
    ]);
    expect(github.calls.map((call) => call.method)).not.toContain('cancelAutoMerge');
    const waiting = await pool.query(
      `select payload from task_events where task_id = $1 and type = 'awaiting_merge'`,
      [id]
    );
    expect(waiting.rows).toEqual([{ payload: { pullRequest: 42 } }]);

    // A later review sends it back. Nothing turned auto-merge on, so there is nothing to cancel.
    await applyOrThrow(
      pool,
      id,
      {
        type: 'github_review',
        headSha: 'def',
        by: 'copilot',
        source: { reviewId: 6 },
        notes: 'Again.',
        overviewOnly: false
      },
      engine
    );
    // It came after the task reached merging: the verified answer is not for it, its round is.
    expect(await reviewsAnsweredAtMerging(pool, id)).toEqual([]);
    expect((await unansweredGitHubReviews(pool, id)).map((review) => review.reviewId)).toEqual([6]);
    // An answer recorded after it, that read only the reviews before it, still leaves it unanswered.
    await appendTaskEvent(pool, {
      taskId: id,
      actor: engine,
      type: 'github_reviews_answered',
      payload: answered.rows[0]!.payload
    });
    expect((await unansweredGitHubReviews(pool, id)).map((review) => review.reviewId)).toEqual([6]);
    await cancelStaleAutoMerges(pool, github.port, seeded.projectId);
    expect(github.calls.map((call) => call.method)).not.toContain('cancelAutoMerge');

    // A trail that records auto-merge as on is turned off until GitHub confirms, once.
    await appendTaskEvent(pool, {
      taskId: id,
      actor: engine,
      type: 'github_auto_merge',
      payload: { merge: 'auto_merge' }
    });
    await cancelStaleAutoMerges(pool, github.port, seeded.projectId);
    await cancelStaleAutoMerges(pool, github.port, seeded.projectId);
    const cancels = github.calls.filter((call) => call.method === 'cancelAutoMerge');
    expect(cancels).toHaveLength(1);
    expect(cancels[0]!.args[0]).toMatchObject({ installationId: 99, pullRequest: 42 });
  });

  test('a pull request title outside the repository format is sent back to the builder', async () => {
    const github = fakeGitHub();
    const agents = createFakePort((request) =>
      request.metadata.role === 'builder'
        ? [
            toolUse({ ...(RESULTS.builder as object), prTitle: 'Rename settings title' }),
            idle('requires_action'),
            toolUse(RESULTS.builder),
            idle('requires_action'),
            idle('end_turn')
          ]
        : succeed(request)
    );
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    const rejection = agents.sent.find((sent) =>
      JSON.stringify(sent.events).includes('does not match the required pattern')
    );
    expect(rejection).toBeDefined();
    expect(
      (github.calls.find((call) => call.method === 'openPullRequest')!.args[0] as { title: string })
        .title
    ).toBe('fix(settings): rename the settings title');
  });

  test("a build writes its pull request body in the project's template, sent back until it keeps every heading", async () => {
    const template = '.github/pull_request_template.md';
    await pool.query(
      `update projects set config = jsonb_set(config, '{docs,pr_template}', $1::jsonb) where id = $2`,
      [JSON.stringify(template), seeded.projectId]
    );
    const github = fakeGitHub({
      files: { [template]: '# Motivation\n\n<!-- Why. -->\n\n# Changes\n\n# Tests\n' }
    });
    const prBody =
      '# Motivation\n\nThe title reads better.\n\n# Changes\n\n- Renamed it.\n\n# Tests\n\n- npm run check';
    const agents = createFakePort((request) =>
      request.metadata.role === 'builder'
        ? [
            toolUse({ ...(RESULTS.builder as object), prBody: '# Motivation\n\nThe title.' }),
            idle('requires_action'),
            toolUse({ ...(RESULTS.builder as object), prBody }),
            idle('requires_action'),
            idle('end_turn')
          ]
        : succeed(request)
    );
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    expect(JSON.stringify(agents.sent)).toContain(
      `Return \`prBody\` written in the project's pull request template, \`${template}\``
    );
    expect(JSON.stringify(agents.sent)).toContain(
      `prBody misses the heading \\"Changes\\" of ${template}`
    );
    const opened = github.calls.find((call) => call.method === 'openPullRequest')!.args[0] as {
      body: string;
    };
    expect(opened.body).toStartWith(
      `${prBody}\n\n---\n\nImplements the approved spec of [Officina task 1]`
    );
    expect(opened.body).not.toContain('Verified:');
  });

  test('a fix round that answers a closer-look review keeps the head, and its answer is posted once the fix is verified', async () => {
    const github = fakeGitHub();
    const unchanged = { outcome: 'unchanged', why: 'The functions build passes locally.' };
    let builds = 0;
    const agents = createFakePort((request) => {
      if (request.metadata.role !== 'builder') return succeed(request);
      builds += 1;
      if (builds === 1) return succeed(request);
      return [
        toolUse(unchanged),
        idle('requires_action'),
        toolUse({ ...unchanged, reviewReply: 'Built the functions bundle: it loads. No change.' }),
        idle('requires_action'),
        idle('end_turn')
      ];
    });
    const taskId = await taskInReady(github, agents);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    await tick(deps, seeded.projectId);
    const head = (await loadTask(pool, taskId))!.task.headSha!;
    await applyOrThrow(
      pool,
      taskId,
      {
        type: 'github_review',
        headSha: head,
        by: 'copilot-pull-request-reviewer[bot]',
        source: { reviewId: 8 },
        notes: '### 🔵 Needs a closer look\n\nThe functions build was unavailable.',
        overviewOnly: true
      },
      { kind: 'engine' }
    );
    // The review arrived while the agent reviewers had not run: it waits for their verdicts.
    expect(await runAgentStep(deps, taskId, 'builder')).toEqual({
      status: 'skipped',
      reason: 'not_due'
    });
    await runAgentStep(deps, taskId, 'reviewer_spec');
    await runAgentStep(deps, taskId, 'reviewer_correctness');

    expect(await runAgentStep(deps, taskId, 'builder')).toEqual({ status: 'applied' });
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      headSha: head
    });
    expect(
      agents.sent.some((sent) =>
        JSON.stringify(sent.events).includes('a GitHub review to answer needs `reviewReply`')
      )
    ).toBe(true);
    // Not posted yet: the agent reviewers may still send this round back.
    expect(answers(github)).toEqual([]);

    await untilVerifying(deps, taskId);
    await applyOrThrow(pool, taskId, { type: 'approve' }, seeded.owner);
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    // The review left nothing on the code, so the answer goes on the conversation, once.
    expect(answers(github).map((call) => call.args[0])).toEqual([
      expect.objectContaining({
        issueNumber: 42,
        body: `Answer to the review by \`copilot-pull-request-reviewer[bot]\`, about commit \`${head.slice(0, 7)}\`.\n\nBuilt the functions bundle: it loads. No change.`
      })
    ]);
  });

  test('a build the agent reviewers send back answers the GitHub review again, and only that answer goes in its threads', async () => {
    const github = fakeGitHub();
    let builds = 0;
    let specReviews = 0;
    const builder = (fields: Record<string, unknown>): ScriptItem[] => [
      toolUse({ ...(RESULTS.builder as object), ...fields }),
      idle('requires_action'),
      idle('end_turn')
    ];
    const agents = createFakePort((request) => {
      if (request.metadata.role === 'reviewer_spec' && ++specReviews === 2) {
        return [
          toolUse({
            outcome: 'changes',
            items: [{ file: COPY, line: 1, issue: 'The spec keeps the name: revert the rename.' }]
          }),
          idle('requires_action'),
          idle('end_turn')
        ];
      }
      if (request.metadata.role !== 'builder') return succeed(request);
      builds += 1;
      if (builds === 1) return succeed(request);
      if (builds === 2) return builder({ reviewReply: 'Renamed it.' });
      return [
        toolUse(RESULTS.builder),
        idle('requires_action'),
        ...builder({ reviewReply: 'Kept the name the spec gives; the rename is a follow-up.' })
      ];
    });
    const taskId = await taskInReady(github, agents);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    await tick(deps, seeded.projectId);
    await runAgentStep(deps, taskId, 'reviewer_spec');
    await runAgentStep(deps, taskId, 'reviewer_correctness');
    await untilVerifying(deps, taskId);
    const head = (await loadTask(pool, taskId))!.task.headSha!;
    await applyOrThrow(
      pool,
      taskId,
      {
        type: 'github_review',
        headSha: head,
        by: 'copilot-pull-request-reviewer[bot]',
        source: { reviewId: 9 },
        notes: 'Rename the variable.',
        overviewOnly: false
      },
      { kind: 'engine' }
    );
    // Round 2 answers the review; the spec reviewer sends it back; round 3 answers it again.
    await untilVerifying(deps, taskId);
    expect(builds).toBe(3);
    const third = agents.sent.filter((sent) =>
      JSON.stringify(sent.events).includes('that an earlier round answered')
    );
    expect(JSON.stringify(third)).toContain('Rename the variable.');
    expect(JSON.stringify(agents.sent)).toContain('a GitHub review to answer needs `reviewReply`');
    expect(answers(github)).toEqual([]);

    await applyOrThrow(pool, taskId, { type: 'approve' }, seeded.owner);
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    expect(answers(github).map((call) => call.args[0])).toEqual([
      expect.objectContaining({
        pullRequest: 42,
        reviewIds: [9],
        body: expect.stringContaining('Kept the name the spec gives; the rename is a follow-up.')
      })
    ]);
    expect(github.calls.filter((call) => call.method === 'resolveReviewThreads')).toHaveLength(1);
  });

  test('a round with no GitHub review to answer cannot finish unchanged', async () => {
    const github = fakeGitHub();
    const agents = createFakePort((request) =>
      request.metadata.role === 'builder'
        ? [
            toolUse({ outcome: 'unchanged', why: 'Nothing to do.' }),
            idle('requires_action'),
            toolUse(RESULTS.builder),
            idle('requires_action'),
            idle('end_turn')
          ]
        : succeed(request)
    );
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    expect(
      agents.sent.some((sent) =>
        JSON.stringify(sent.events).includes('`unchanged` only answers a GitHub review')
      )
    ).toBe(true);
  });

  test('the approval chooser plans the spec gate on the default branch with the members in its brief', async () => {
    const taskId = await taskInSpeccing();
    const github = fakeGitHub();
    const agents = createFakePort((request) =>
      request.metadata.role === 'chooser'
        ? [
            toolUse({
              ...(RESULTS.chooser as object),
              approval: {
                depth: 'device',
                rationale: 'Touches the paywall.',
                extraApprovals: [{ domain: 'product', reason: 'Pricing copy.' }],
                verifiers: [{ memberId: '00000000-0000-4000-8000-000000000000', reason: 'x' }]
              }
            }),
            idle('requires_action'),
            toolUse({
              ...(RESULTS.chooser as object),
              approval: {
                depth: 'device',
                rationale: 'Touches the paywall.',
                extraApprovals: [{ domain: 'product', reason: 'Pricing copy.' }],
                verifiers: [{ memberId: seeded.ownerId, reason: 'Requested it.' }]
              }
            }),
            idle('requires_action'),
            idle('end_turn')
          ]
        : succeed(request)
    );
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    await runAgentStep(deps, taskId, 'spec');
    expect(
      (await applyCommand(pool, { taskId, command: { type: 'approve' }, actor: seeded.owner })).ok
    ).toBe(false);

    expect(await runAgentStep(deps, taskId, 'chooser')).toEqual({ status: 'applied' });
    const session = agents.sessions.find((item) => item.metadata.role === 'chooser')!;
    expect(session.repository.branch).toBe('main');
    const brief = (
      agents.sent.find((sent) => JSON.stringify(sent.events).includes('Project members'))!
        .events[0] as { text: string }
    ).text;
    expect(brief).toContain(`\`${seeded.ownerId}\` Antonio, owner`);
    expect(brief).toContain('Spec awaiting approval (version 1)');
    expect(JSON.stringify(agents.sent)).toContain('is not a member of this project');

    const task = (await loadTask(pool, taskId))!.task;
    expect(task.approvalPlans.spec_review).toMatchObject({
      subject: 'spec:1',
      depth: 'device',
      extra: [{ requirement: { domain: 'product' }, reason: 'Pricing copy.' }],
      verifiers: [{ memberId: seeded.ownerId, reason: 'Requested it.' }]
    });
    expect(await runAgentStep(deps, taskId, 'chooser')).toEqual({
      status: 'skipped',
      reason: 'not_due'
    });
  });

  test('a new file the catalog does not list sends the build back with the finding', async () => {
    await pool.query(
      `update projects set config = jsonb_set(config, '{docs,catalogs}',
         '{"src/lib/constants/**": "messages.md"}') where id = $1`,
      [seeded.projectId]
    );
    const github = fakeGitHub({ addedPaths: [COPY] });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'building',
      headSha: 'sha1',
      fixRounds: 1,
      blocked: null
    });
    const [finding] = await feedbackSinceLastPush(pool, taskId);
    expect(finding).toContain(`\`${COPY}\``);
    expect(finding).toContain('`docs/ai/messages.md`');
    expect(github.calls.some((call) => call.method === 'openPullRequest')).toBe(false);
    // The page is read at the head the diff came from, not taken from the agent's word.
    expect(github.calls).toContainEqual({
      method: 'readFile',
      args: [
        {
          installationId: 99,
          repo: 'ViciApp/vici-app',
          path: 'docs/ai/messages.md',
          branch: 'sha1'
        }
      ]
    });
  });

  // What a builder's run can end with after a member took the build over while it ran.
  const lateEndings: [string, ScriptItem[]][] = [
    ['a block', [toolUse({ outcome: 'blocked', question: 'Which title?' }), idle('end_turn')]],
    ['a failure', [toolUse({ outcome: 'failed', why: 'tests fail' }), idle('end_turn')]],
    [
      'a handoff',
      [
        toolUse({
          outcome: 'needs_person',
          needs: [HANDOFF_NEED_KEYS[0]],
          why: 'A person must decide.',
          asks: ['Decide.']
        }),
        idle('end_turn')
      ]
    ],
    ['no result', [idle('end_turn')]]
  ];
  for (const [ending, items] of lateEndings) {
    test(`a build a member took over while the agent ran stays theirs, whatever the run ends with: ${ending}`, async () => {
      let taskId = '';
      const github = fakeGitHub();
      const agents = createFakePort((request) =>
        request.metadata.role === 'builder'
          ? [
              async () => void (await applyOrThrow(pool, taskId, { type: 'claim' }, seeded.owner)),
              ...items
            ]
          : succeed(request)
      );
      taskId = await taskInReady(github, agents);
      await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

      expect((await loadTask(pool, taskId))?.task).toMatchObject({
        stage: 'building',
        assignee: { kind: 'member', memberId: seeded.ownerId },
        blocked: null
      });
      expect((await runStatuses(taskId)).at(-1)).toEqual({
        agent_role: 'builder',
        status: 'failed'
      });
    });
  }

  test('a build released after a takeover and given to the agent again ignores the old run', async () => {
    let taskId = '';
    const github = fakeGitHub();
    const agents = createFakePort((request) =>
      request.metadata.role === 'builder'
        ? [
            async () => {
              // Taken over, stopped by the scheduler, let go, and dispatched to the builder again.
              await applyOrThrow(pool, taskId, { type: 'claim' }, seeded.owner);
              await failTakenOverRuns(pool);
              await applyOrThrow(pool, taskId, { type: 'release' }, seeded.owner);
              await applyOrThrow(
                pool,
                taskId,
                { type: 'dispatch', assignee: { kind: 'agent', role: 'builder' }, openInLane: 0 },
                { kind: 'engine' }
              );
            },
            toolUse({ outcome: 'blocked', question: 'Which title?' }),
            idle('end_turn')
          ]
        : succeed(request)
    );
    taskId = await taskInReady(github, agents);
    const report = await tick(
      { pool, github: github.port, agents, publicUrl: PUBLIC_URL },
      seeded.projectId
    );

    expect(report.steps.find((step) => step.role === 'builder')?.result).toMatchObject({
      status: 'discarded'
    });
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'building',
      assignee: { kind: 'agent', role: 'builder' },
      blocked: null
    });
    expect((await runStatuses(taskId)).at(-1)).toEqual({ agent_role: 'builder', status: 'failed' });
  });

  test('a build taken over before its session started is stopped as soon as the session exists', async () => {
    let taskId = '';
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    taskId = await taskInReady(github, agents);
    const createSession = agents.createSession.bind(agents);
    agents.createSession = async (request) => {
      if (request.metadata.role === 'builder') {
        // The member claims, and the scheduler stops the run, while it has no session yet.
        await applyOrThrow(pool, taskId, { type: 'claim' }, seeded.owner);
        expect(await failTakenOverRuns(pool)).toEqual([
          { id: request.metadata.run_id!, externalId: null }
        ]);
      }
      return createSession(request);
    };
    const report = await tick(
      { pool, github: github.port, agents, publicUrl: PUBLIC_URL },
      seeded.projectId
    );
    expect(report.steps.find((step) => step.role === 'builder')?.result).toEqual({
      status: 'discarded',
      reason: 'the run was stopped before its session started'
    });

    const session = `sesn_${agents.sessions.length}`;
    expect(agents.sent.filter((sent) => sent.sessionId === session)).toEqual([
      { sessionId: session, events: [{ type: 'user.interrupt' }] }
    ]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'building',
      assignee: { kind: 'member', memberId: seeded.ownerId },
      blocked: null
    });
    const { rows } = await pool.query<{ status: string; error: string }>(
      `select status, result->>'error' as error from runs where task_id = $1
         and agent_role = 'builder'`,
      [taskId]
    );
    expect(rows).toEqual([
      { status: 'failed', error: 'a member took the build over while this run was in progress' }
    ]);
  });

  test('a member who takes a build over stops the agent run, once, whatever stage their work reached, and only on their task', async () => {
    const taken = await taskInReady();
    const handedIn = await taskInReady();
    const kept = await taskInReady();
    for (const taskId of [taken, handedIn, kept]) {
      await applyOrThrow(
        pool,
        taskId,
        { type: 'dispatch', assignee: { kind: 'agent', role: 'builder' }, openInLane: 0 },
        { kind: 'engine' }
      );
    }
    const runs: Record<string, string> = {};
    for (const taskId of [taken, handedIn, kept]) {
      const run = await startRun(pool, {
        taskId,
        stage: 'building',
        role: 'builder',
        agentVersion: 1,
        runner: 'managed-agents'
      });
      if (!run.ok) throw new Error(run.error);
      runs[taskId] = run.runId;
    }
    await pool.query("update runs set external_id = 'sesn_taken' where id = $1", [runs[taken]]);
    await applyOrThrow(pool, taken, { type: 'claim' }, seeded.owner);
    await applyOrThrow(pool, handedIn, { type: 'claim' }, seeded.owner);
    // Handed in before the scheduler's next pass: the member's build is in review already.
    await applyOrThrow(
      pool,
      handedIn,
      {
        type: 'push',
        headSha: 'dev1',
        changedPaths: ['src/app.ts'],
        addedPaths: [],
        catalogPages: {},
        diffLines: 3
      },
      seeded.owner
    );
    expect((await loadTask(pool, handedIn))?.task.stage).toBe('reviewing');

    expect((await failTakenOverRuns(pool)).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      [
        { id: runs[taken]!, externalId: 'sesn_taken' },
        { id: runs[handedIn]!, externalId: null }
      ].sort((a, b) => a.id.localeCompare(b.id))
    );
    expect(await failTakenOverRuns(pool)).toEqual([]);
    expect(await runStatuses(taken)).toContainEqual({ agent_role: 'builder', status: 'failed' });
    expect(await runStatuses(handedIn)).toContainEqual({ agent_role: 'builder', status: 'failed' });
    expect(await runStatuses(kept)).toContainEqual({ agent_role: 'builder', status: 'running' });
  });

  test('a build paused and resumed before its result is applied drops the result, and the builder runs again', async () => {
    let taskId = '';
    let pausedOnce = false;
    const github = fakeGitHub();
    const agents = createFakePort((request) =>
      request.metadata.role === 'builder' && !pausedOnce
        ? [
            async () => {
              // Paused and resumed while the build runs, before its result is applied.
              pausedOnce = true;
              await applyOrThrow(pool, taskId, { type: 'pause' }, seeded.owner);
              await applyOrThrow(pool, taskId, { type: 'resume' }, seeded.owner);
            },
            ...succeed(request)
          ]
        : succeed(request)
    );
    taskId = await taskInReady(github, agents);
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };

    const first = await tick(deps, seeded.projectId);
    expect(first.steps.find((step) => step.role === 'builder')?.result).toMatchObject({
      status: 'discarded'
    });
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'building',
      assignee: { kind: 'agent', role: 'builder' },
      headSha: null,
      blocked: null,
      paused: false
    });
    expect((await runStatuses(taskId)).at(-1)).toEqual({ agent_role: 'builder', status: 'failed' });
    // The step ended its run itself, so the scheduler has nothing left to stop.
    expect(await failPausedRuns(pool)).toEqual([]);

    const second = await tick(deps, seeded.projectId);
    expect(second.steps.find((step) => step.role === 'builder')?.result).toEqual({
      status: 'applied'
    });
    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
  });

  test('a run in progress when its task is paused is stopped on the next pass even once resumed, once, and only on its task', async () => {
    const paused = await taskInReady();
    const kept = await taskInReady();
    const runs: Record<string, string> = {};
    for (const taskId of [paused, kept]) {
      await applyOrThrow(
        pool,
        taskId,
        { type: 'dispatch', assignee: { kind: 'agent', role: 'builder' }, openInLane: 0 },
        { kind: 'engine' }
      );
      const run = await startRun(pool, {
        taskId,
        stage: 'building',
        role: 'builder',
        agentVersion: 1,
        runner: 'managed-agents'
      });
      if (!run.ok) throw new Error(run.error);
      runs[taskId] = run.runId;
    }
    await pool.query("update runs set external_id = 'sesn_paused' where id = $1", [runs[paused]]);
    await applyOrThrow(pool, paused, { type: 'pause' }, seeded.owner);
    await applyOrThrow(pool, paused, { type: 'resume' }, seeded.owner);

    expect(await failPausedRuns(pool)).toEqual([{ id: runs[paused]!, externalId: 'sesn_paused' }]);
    expect(await failPausedRuns(pool)).toEqual([]);
    const { rows } = await pool.query<{ status: string; error: string }>(
      "select status, result->>'error' as error from runs where id = $1",
      [runs[paused]]
    );
    expect(rows).toEqual([
      { status: 'failed', error: 'the task was paused while this run was in progress' }
    ]);
    expect(await runStatuses(kept)).toEqual([
      { agent_role: 'spec', status: 'succeeded' },
      { agent_role: 'chooser', status: 'succeeded' },
      { agent_role: 'builder', status: 'running' }
    ]);
    // The role can be claimed again, and a run started after the resume is not stopped.
    const again = await startRun(pool, {
      taskId: paused,
      stage: 'building',
      role: 'builder',
      agentVersion: 1,
      runner: 'managed-agents'
    });
    expect(again.ok).toBe(true);
    expect(await failPausedRuns(pool)).toEqual([]);
  });

  test('a push to any other branch blocks the task and opens no pull request', async () => {
    const github = fakeGitHub();
    const agents = createFakePort((request) =>
      request.metadata.role === 'builder'
        ? [
            toolUse({ ...(RESULTS.builder as object), branch: 'officina/elsewhere' }),
            idle('end_turn')
          ]
        : succeed(request)
    );
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    const stored = await loadTask(pool, taskId);
    expect(stored?.task.blocked?.question).toContain('officina/elsewhere');
    expect(github.calls.some((call) => call.method === 'openPullRequest')).toBe(false);
    expect((await runStatuses(taskId)).at(-1)).toEqual({ agent_role: 'builder', status: 'failed' });
  });

  test('a builder that moves the default branch or a tag is blocked before its result counts', async () => {
    const github = fakeGitHub({
      refs: [
        REFS,
        { branches: { ...REFS.branches, main: 'evil' }, tags: { ...REFS.tags, 'v9.9.9': 'evil' } }
      ]
    });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    const stored = await loadTask(pool, taskId);
    expect(stored?.task.stage).toBe('building');
    expect(stored?.task.headSha).toBeNull();
    expect(stored?.task.blocked).toMatchObject({ askedOf: { role: 'maintainer' } });
    expect(stored?.task.blocked?.question).toContain('main moved from main1 to evil');
    expect(stored?.task.blocked?.question).toContain(
      'tag v9.9.9 was created on a commit that is not on main'
    );
    expect(github.calls.filter((call) => call.method === 'refSnapshot')).toHaveLength(2);
    expect(github.calls.some((call) => call.method === 'openPullRequest')).toBe(false);
    expect((await runStatuses(taskId)).at(-1)).toEqual({ agent_role: 'builder', status: 'failed' });
  });

  /** A build during which the tags go from `REFS`' to `tags`, with `onDefault` already on main. */
  const buildWithTags = async (tags: Record<string, string>, onDefault: string[] = []) => {
    const github = fakeGitHub({
      refs: [REFS, { branches: REFS.branches, tags }],
      onDefault
    });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);
    return { task: (await loadTask(pool, taskId))?.task, github };
  };

  test('a new tag on a commit already on the default branch does not stop the build', async () => {
    const { task, github } = await buildWithTags({ ...REFS.tags, 'v1.1.0': 'main1' }, ['main1']);

    expect(task).toMatchObject({ stage: 'reviewing', blocked: null });
    expect(github.calls.find((call) => call.method === 'isOnBranch')?.args[0]).toMatchObject({
      sha: 'main1',
      branch: 'main'
    });
  });

  test('a new tag on a commit that is not on the default branch stops the build', async () => {
    const { task } = await buildWithTags({ ...REFS.tags, 'v1.1.0': 'sha1' }, ['main1']);

    expect(task?.blocked?.question).toContain(
      'tag v1.1.0 was created on a commit that is not on main'
    );
  });

  test('a tag moved during the build stops it, even onto the default branch', async () => {
    const { task } = await buildWithTags({ 'v1.0.0': 'main1' }, ['main1']);

    expect(task?.blocked?.question).toContain('tag v1.0.0 moved from tag1 to main1');
  });

  /**
   * A build during which people accept a learning whose edit Officina wrote as `learn1` on `main1`,
   * and the learning's branch ends on `branchHead`; then the task.
   */
  const buildWhileLearningAccepted = async (branchHead: string, onDefault = ['main1']) => {
    const taskId = await taskInReady();
    const { rows } = await pool.query<{ id: string }>(
      'select id from runs where task_id = $1 limit 1',
      [taskId]
    );
    await insertLearnings(pool, {
      projectId: seeded.projectId,
      taskId,
      runId: rows[0]!.id,
      learnings: [
        {
          title: 'Name settings copy',
          lesson: 'Copy names the screen.',
          evidence: 'The review asked for it.',
          target: 'docs',
          edit: { file: 'AGENTS.md', text: 'x\n' }
        }
      ]
    });
    const [learning] = await listLearnings(pool, seeded.projectId);
    const branch = branchForLearning(learning!);
    const github = fakeGitHub({
      refs: [REFS, { branches: { ...REFS.branches, [branch]: branchHead }, tags: REFS.tags }],
      pushes: { [branch]: { actor: APP_LOGIN, after: branchHead } },
      onDefault,
      afterBuild: async () => {
        await decideLearning(pool, {
          id: learning!.id,
          claim: (await claimLearningDecision(pool, seeded.projectId, learning!.id, {
            memberId: seeded.ownerId,
            decision: 'accept'
          }))!,
          status: 'accepted',
          memberId: seeded.ownerId,
          note: null,
          branchCommit: { sha: 'learn1', parentSha: 'main1' }
        });
      }
    });
    const agents = createFakePort(succeed);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);
    return { task: (await loadTask(pool, taskId))?.task, branch };
  };

  test("Officina's push of a learning people accepted during the build does not stop it", async () => {
    const { task } = await buildWhileLearningAccepted('learn1');

    expect(task).toMatchObject({ stage: 'reviewing', blocked: null });
  });

  test('a learning branch holding anything but the commit Officina wrote stops the build', async () => {
    const { task, branch } = await buildWhileLearningAccepted('evil');

    expect(task?.blocked?.question).toContain(
      `branch ${branch} was created with Officina's GitHub App`
    );
  });

  test('a learning branch whose Officina commit sits on a commit not on the default branch stops the build', async () => {
    const { task, branch } = await buildWhileLearningAccepted('learn1', []);

    expect(task?.blocked?.question).toContain(`branch ${branch} was created`);
  });

  test('a pull request merged into the default branch during a build is not a builder push', async () => {
    const github = fakeGitHub({
      refs: [REFS, { branches: { ...REFS.branches, main: 'merged1' }, tags: REFS.tags }],
      merges: ['merged1']
    });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      blocked: null
    });
    expect(
      github.calls.find((call) => call.method === 'isPullRequestMerge')!.args[0]
    ).toMatchObject({ sha: 'merged1', base: 'main', since: 'main1' });
  });

  test('a builder pushes with a token of its own, revoked before the refs are checked', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    const order = github.calls
      .map((call) => call.method)
      .filter((method) => ['runToken', 'refSnapshot', 'revokeToken'].includes(method));
    // The refs are read before the token exists, so nothing is left to revoke if that fails.
    expect(order).toEqual(['refSnapshot', 'runToken', 'revokeToken', 'refSnapshot']);
    expect(github.calls.find((call) => call.method === 'revokeToken')!.args).toEqual([
      'token-write'
    ]);
  });

  const taskInBuilding = async (github: ReturnType<typeof fakeGitHub>) => {
    const taskId = await taskInReady(github);
    await applyOrThrow(
      pool,
      taskId,
      { type: 'dispatch', assignee: { kind: 'agent', role: 'builder' }, openInLane: 0 },
      { kind: 'engine' }
    );
    return taskId;
  };

  test('no token is minted for a build whose starting refs cannot be read', async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const taskId = await taskInBuilding(github);
    const port = {
      ...github.port,
      refSnapshot: async () => {
        throw new Error('GitHub 502 on the refs');
      }
    };
    await expect(
      runAgentStep({ pool, github: port, agents, publicUrl: PUBLIC_URL }, taskId, 'builder')
    ).rejects.toThrow('GitHub 502 on the refs');
    expect(github.calls.filter((call) => call.method === 'runToken')).toEqual([]);
  });

  test('a build that fails after its session still records what the session used', async () => {
    const github = fakeGitHub();
    const taskId = await taskInBuilding(github);
    const port = {
      ...github.port,
      pushFacts: async () => {
        throw new Error('GitHub 502 on the compare');
      }
    };
    await expect(
      runAgentStep(
        { pool, github: port, agents: createFakePort(succeed), publicUrl: PUBLIC_URL },
        taskId,
        'builder'
      )
    ).rejects.toThrow('GitHub 502 on the compare');
    const run = await pool.query(
      `select status, list_cost_cents, input_tokens::int, output_tokens::int,
         cache_read_tokens::int, cache_write_tokens::int
       from runs where task_id = $1 and agent_role = 'builder'`,
      [taskId]
    );
    expect(run.rows).toEqual([
      {
        status: 'failed',
        list_cost_cents: 12,
        input_tokens: 40,
        output_tokens: 1_500,
        cache_read_tokens: 90_000,
        cache_write_tokens: 12_000
      }
    ]);
  });

  test("a token GitHub fails to revoke is tried again, and the build's result still applies", async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const taskId = await taskInBuilding(github);
    let revokes = 0;
    const flaky = {
      ...github.port,
      revokeToken: async () => {
        revokes += 1;
        if (revokes === 1) throw new Error('GitHub 502 on /installation/token');
      }
    };
    const result = await runAgentStep(
      { pool, github: flaky, agents, publicUrl: PUBLIC_URL },
      taskId,
      'builder'
    );
    expect(result).toEqual({ status: 'applied' });
    expect(revokes).toBe(2);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
  });

  test("a token GitHub refuses to revoke every time is on the run's log, and the result stands", async () => {
    const github = fakeGitHub();
    const agents = createFakePort(succeed);
    const second = await taskInBuilding(github);
    const refusing = {
      ...github.port,
      revokeToken: async () => {
        throw new Error('GitHub 502 on /installation/token');
      }
    };
    expect(
      await runAgentStep(
        { pool, github: refusing, agents, publicUrl: PUBLIC_URL },
        second,
        'builder'
      )
    ).toEqual({ status: 'applied' });
    const logged = await pool.query(
      `select 1 from run_events e join runs r on r.id = e.run_id
       where r.task_id = $1 and e.type = 'token_revoke_failed'`,
      [second]
    );
    expect(logged.rowCount).toBe(1);
  });

  test('a shutdown during a build interrupts its session and revokes its token, once', async () => {
    const github = fakeGitHub();
    const taskId = await taskInBuilding(github);
    let stopped: boolean | undefined;
    const agents = createFakePort((request) =>
      request.metadata.role === 'builder'
        ? [
            async () => {
              stopped = await liveRuns.stopAll(1_000);
            },
            idle('end_turn')
          ]
        : succeed(request)
    );
    const liveRuns = createLiveRuns({ agents, github: github.port });
    await runAgentStep(
      { pool, github: github.port, agents, publicUrl: PUBLIC_URL, liveRuns },
      taskId,
      'builder'
    );
    expect(stopped).toBe(true);
    expect(agents.log).toContain('send sesn_1 user.interrupt');
    expect(
      github.calls.filter((call) => call.method === 'revokeToken').map((call) => call.args)
    ).toEqual([['token-write']]);
  });

  test('a builder that moves or creates any branch but its own is blocked', async () => {
    const github = fakeGitHub({
      refs: [
        REFS,
        {
          branches: {
            ...REFS.branches,
            'officina/task-1': 'sha1',
            'officina/task-9': 'evil',
            'feature/x': 'evil'
          },
          tags: REFS.tags
        }
      ]
    });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    const question = (await loadTask(pool, taskId))?.task.blocked?.question;
    expect(question).toContain(
      "branch officina/task-9 moved from other1 to evil with Officina's GitHub App"
    );
    expect(question).toContain("branch feature/x was created with Officina's GitHub App");
    expect(question).not.toContain('branch officina/task-1');
    expect(github.calls.some((call) => call.method === 'openPullRequest')).toBe(false);
  });

  const MOVED_MAIN: RefSnapshot = { branches: { ...REFS.branches, main: 'evil' }, tags: REFS.tags };

  /**
   * A builder that runs `script` instead of submitting its result, and then the step's outcome; the
   * step writes through `db`.
   */
  const buildRunning = async (
    script: ScriptItem[],
    refs: RefSnapshot[] = [REFS, MOVED_MAIN],
    db: Pool = pool
  ) => {
    const github = fakeGitHub({ refs });
    const agents = createFakePort((request) =>
      request.metadata.role === 'builder' ? script : succeed(request)
    );
    const taskId = await taskInReady(github, agents);
    await applyOrThrow(
      pool,
      taskId,
      { type: 'dispatch', assignee: { kind: 'agent', role: 'builder' }, openInLane: 0 },
      ENGINE
    );
    const deps = { pool, github: github.port, agents, publicUrl: PUBLIC_URL };
    return { taskId, deps, step: runAgentStep({ ...deps, pool: db }, taskId, 'builder') };
  };

  const lastBuildRun = async (taskId: string) =>
    (
      await pool.query<{ id: string; status: string; result: Record<string, unknown> }>(
        `select id, status, result from runs where task_id = $1 and agent_role = 'builder'
         order by created_at desc limit 1`,
        [taskId]
      )
    ).rows[0]!;

  test('a builder event Postgres cannot store is recorded without the NUL and the refs are still checked', async () => {
    const { taskId, step } = await buildRunning([
      { type: 'agent.message', id: 'sevt_nul', content: [{ type: 'text', text: 'do\u0000ne' }] },
      toolUse(RESULTS.builder),
      idle('requires_action'),
      idle('end_turn')
    ]);

    expect(await step).toMatchObject({ status: 'blocked' });
    expect((await loadTask(pool, taskId))?.task.blocked?.question).toContain(
      'main moved from main1 to evil'
    );
    const run = await lastBuildRun(taskId);
    const events = await pool.query<{ payload: { content: { text: string }[] } }>(
      "select payload from run_events where run_id = $1 and type = 'agent.message'",
      [run.id]
    );
    expect(events.rows.map((row) => row.payload.content[0]!.text)).toEqual(['done']);
  });

  test('a build session that throws still has its refs checked, and blocks on what moved', async () => {
    const { taskId, step } = await buildRunning([
      async () => {
        throw new Error('stream lost');
      }
    ]);

    expect(await step).toMatchObject({ status: 'blocked' });
    expect((await loadTask(pool, taskId))?.task.blocked?.question).toContain(
      'While the builder ran, branch main moved from main1 to evil'
    );
    expect(await lastBuildRun(taskId)).toMatchObject({
      status: 'failed',
      result: { error: 'stream lost', refsChanged: [expect.stringContaining('main moved')] }
    });
  });

  test('a build that moved refs blocks its task before its run ends', async () => {
    const { taskId, step } = await buildRunning([toolUse(RESULTS.builder), idle('end_turn')]);
    expect(await step).toMatchObject({ status: 'blocked' });

    const { rows } = await pool.query<{ blockedFirst: boolean }>(
      `select (select max(created_at) from task_events where task_id = $1 and type = 'blocked')
                < (select finished_at from runs where id = $2) as "blockedFirst"`,
      [taskId, (await lastBuildRun(taskId)).id]
    );
    expect(rows[0]?.blockedFirst).toBe(true);
  });

  /** A build left running by a process that died during its session, then the engine's next boot. */
  const orphanedBuild = async (refs: RefSnapshot[]) => {
    let started!: () => void;
    const inSession = new Promise<void>((resolve) => (started = resolve));
    const { taskId, deps } = await buildRunning(
      [async () => started(), () => new Promise<void>(() => {})],
      refs
    );
    await inSession;
    await failOrphanedRuns(pool);
    return { taskId, deps, blocked: await guardOrphanedBuilds(deps) };
  };

  /** `pool`, except that no transaction can start while `refused()` says so. */
  const refusingTransactions = (refused: () => boolean): Pool =>
    new Proxy(pool, {
      get: (target, key) => {
        if (key === 'connect' && refused())
          return () => Promise.reject(new Error('connection refused'));
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });

  test('a build whose task could not be blocked for its refs is checked again when the engine starts', async () => {
    let refused = false;
    const { taskId, deps, step } = await buildRunning(
      [
        async () => {
          refused = true;
          throw new Error('stream lost');
        }
      ],
      [REFS, MOVED_MAIN],
      refusingTransactions(() => refused)
    );
    await expect(step).rejects.toThrow('connection refused');
    refused = false;
    expect((await loadTask(pool, taskId))?.task.blocked).toBeNull();
    expect((await lastBuildRun(taskId)).status).toBe('failed');

    expect(await failOrphanedRuns(pool)).toEqual([]);
    expect(await guardOrphanedBuilds(deps)).toEqual([
      {
        runId: expect.any(String),
        reason: expect.stringContaining('main moved from main1 to evil')
      }
    ]);
    expect((await loadTask(pool, taskId))?.task.blocked?.question).toContain(
      'While the builder ran, branch main moved from main1 to evil'
    );
  });

  test('a start whose check of an orphaned build fails leaves it to the next start', async () => {
    let started!: () => void;
    const inSession = new Promise<void>((resolve) => (started = resolve));
    const { taskId, deps } = await buildRunning([
      async () => started(),
      () => new Promise<void>(() => {})
    ]);
    await inSession;
    await failOrphanedRuns(pool);
    await expect(
      guardOrphanedBuilds({ ...deps, pool: refusingTransactions(() => true) })
    ).rejects.toThrow('connection refused');

    expect(await failOrphanedRuns(pool)).toEqual([]);
    expect(await guardOrphanedBuilds(deps)).toHaveLength(1);
    expect((await loadTask(pool, taskId))?.task.blocked?.question).toContain(
      'main moved from main1 to evil'
    );
    expect(await guardOrphanedBuilds(deps)).toEqual([]);
  });

  test('a build orphaned by a restart is checked against the refs it started from', async () => {
    const { taskId, blocked } = await orphanedBuild([REFS, MOVED_MAIN]);

    expect(blocked).toEqual([
      {
        runId: expect.any(String),
        reason: expect.stringContaining('main moved from main1 to evil')
      }
    ]);
    expect((await loadTask(pool, taskId))?.task.blocked).toMatchObject({
      askedOf: { role: 'maintainer' },
      question: expect.stringContaining('main moved from main1 to evil')
    });
    expect(await lastBuildRun(taskId)).toMatchObject({
      status: 'failed',
      result: {
        error: 'the engine restarted while this run was in progress',
        refsChanged: [expect.stringContaining('main moved')]
      }
    });
  });

  test('a build orphaned by a restart with its refs as they were is only failed, and checked once', async () => {
    const { taskId, deps, blocked } = await orphanedBuild([REFS, REFS, MOVED_MAIN]);

    expect(blocked).toEqual([]);
    expect((await loadTask(pool, taskId))?.task.blocked).toBeNull();
    expect((await lastBuildRun(taskId)).status).toBe('failed');
    expect(await guardOrphanedBuilds(deps)).toEqual([]);
    expect((await loadTask(pool, taskId))?.task.blocked).toBeNull();
  });

  /** A build that moves main, on a task that comes to wait on `question` while the build runs. */
  const buildWhileAsked = async (question: Command, actor: Actor) => {
    let taskId = '';
    const github = fakeGitHub({
      refs: [REFS, MOVED_MAIN],
      afterBuild: async () => {
        await applyOrThrow(pool, taskId, question, actor);
      }
    });
    const agents = createFakePort(succeed);
    taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);
    return (await loadTask(pool, taskId))?.task;
  };

  test('refs moved during a build reach the question a person asked meanwhile', async () => {
    const task = await buildWhileAsked(
      { type: 'block', question: 'Which colour?', askedOf: { role: 'maintainer' } },
      seeded.owner
    );

    expect(task?.blocked?.askedOf).toEqual({ role: 'maintainer' });
    expect(task?.blocked?.question).toStartWith('Which colour?');
    expect(task?.blocked?.question).toContain('main moved from main1 to evil');
  });

  test("refs moved during a build reach a hold for the owner, which stays the owner's", async () => {
    const task = await buildWhileAsked({ type: 'block', ...ownerHold(['secrets']) }, ENGINE);

    expect(task?.blocked?.askedOf).toEqual({ role: 'owner' });
    expect(task?.blocked?.question).toContain('main moved from main1 to evil');
  });

  test('refs moved by a build a restart left behind reach the question the task holds', async () => {
    let started!: () => void;
    const inSession = new Promise<void>((resolve) => (started = resolve));
    const { taskId, deps } = await buildRunning([
      async () => started(),
      () => new Promise<void>(() => {})
    ]);
    await inSession;
    await applyOrThrow(
      pool,
      taskId,
      { type: 'block', question: 'Which colour?', askedOf: { role: 'contributor' } },
      seeded.owner
    );
    await failOrphanedRuns(pool);
    await guardOrphanedBuilds(deps);

    expect((await loadTask(pool, taskId))?.task.blocked).toMatchObject({
      askedOf: { role: 'maintainer' },
      question: expect.stringContaining('main moved from main1 to evil')
    });
  });

  test('the branch of another task whose build runs alongside may move', async () => {
    const github = fakeGitHub({
      refs: [REFS, { branches: { ...REFS.branches, 'officina/task-2': 'theirs' }, tags: REFS.tags }]
    });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    const other = await taskInSpeccing();
    await startRun(pool, {
      taskId: other,
      stage: 'building',
      role: 'builder',
      agentVersion: 1,
      runner: 'managed_agents'
    });
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      blocked: null
    });
  });

  test('the branch of another task whose build ended before this one began may not move', async () => {
    const github = fakeGitHub({
      refs: [REFS, { branches: { ...REFS.branches, 'officina/task-2': 'evil' }, tags: REFS.tags }]
    });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    const other = await taskInSpeccing();
    const earlier = await startRun(pool, {
      taskId: other,
      stage: 'building',
      role: 'builder',
      agentVersion: 1,
      runner: 'managed_agents'
    });
    if (!earlier.ok) throw new Error(earlier.error);
    await finishRun(pool, earlier.runId, { status: 'succeeded', usage: NO_USAGE, result: {} });
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task.blocked?.question).toContain(
      'branch officina/task-2 was created'
    );
  });

  test('a person or another bot moving a branch during the build does not stop it', async () => {
    const github = fakeGitHub({
      refs: [
        REFS,
        {
          branches: {
            ...REFS.branches,
            'officina/task-9': 'deps1',
            'feature/x': 'person1',
            'release-please--branches--main': 'release1'
          },
          tags: REFS.tags
        }
      ],
      pushes: {
        'officina/task-9': { actor: 'dependabot[bot]', after: 'deps1' },
        'feature/x': { actor: 'octocat', after: 'person1' },
        'release-please--branches--main': { actor: 'release-please[bot]', after: 'release1' }
      }
    });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      blocked: null
    });
    const asked = github.calls.filter((call) => call.method === 'refActivity');
    expect(asked.map((call) => (call.args[0] as { refName: string }).refName).sort()).toEqual([
      'refs/heads/feature/x',
      'refs/heads/officina/task-9',
      'refs/heads/release-please--branches--main'
    ]);
  });

  test('a branch that moved with no pusher GitHub can name stops the build', async () => {
    const github = fakeGitHub({
      refs: [REFS, { branches: { ...REFS.branches, 'feature/x': 'ghost' }, tags: REFS.tags }],
      pushes: { 'feature/x': null }
    });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);

    expect((await loadTask(pool, taskId))?.task.blocked?.question).toContain(
      'branch feature/x was created and GitHub shows no one who did it'
    );
  });

  /**
   * A build during which Officina records its own status commit `status9` on another task's
   * branch, while the App's push of it shows on `movedOn` (by default that same branch).
   */
  const buildBesideOwnStatusCommit = async (movedOn?: string) => {
    let other = '';
    const otherBranch = branchForTask(2);
    const moved = movedOn ?? otherBranch;
    const before = { branches: { ...REFS.branches, [otherBranch]: 'theirs1' }, tags: REFS.tags };
    const github = fakeGitHub({
      refs: [before, { branches: { ...before.branches, [moved]: 'status9' }, tags: REFS.tags }],
      pushes: { [moved]: { actor: APP_LOGIN, after: 'status9' } },
      afterBuild: () =>
        appendTaskEvent(pool, {
          taskId: other,
          actor: ENGINE,
          type: 'spec_status_set',
          payload: { status: 'Implemented (#7)', path: SPEC, commitSha: 'status9' }
        })
    });
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(github, agents);
    other = await taskInSpeccing();
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);
    return (await loadTask(pool, taskId))?.task;
  };

  test("Officina's own status commit on another task's branch during the build does not stop it", async () => {
    expect(await buildBesideOwnStatusCommit()).toMatchObject({ stage: 'reviewing', blocked: null });
  });

  test("Officina's status commit counts as its own only on the branch it was recorded for", async () => {
    const task = await buildBesideOwnStatusCommit('feature/x');

    expect(task?.blocked?.question).toContain(
      "branch feature/x was created with Officina's GitHub App"
    );
  });

  test('a spec status commit stands for the verified head only when it sits right on it', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    const ref = { installationId: 99, repo: 'ViciApp/vici-app' };
    const sync = (github: ReturnType<typeof fakeGitHub>, status: string) =>
      syncSpecStatus(pool, github.port, {
        taskId,
        ref,
        branch: 'officina/task-1',
        base: 'main',
        specDir: 'docs/specs',
        status
      });
    const statusEvents = async () =>
      (
        await pool.query<{ payload: Record<string, unknown> }>(
          "select payload from task_events where task_id = $1 and type = 'spec_status_set' order by id",
          [taskId]
        )
      ).rows.map((row) => row.payload);

    // Someone pushed on top of the verified head 'abc': no status commit is written.
    const moved = fakeGitHub({ branchHead: 'foreign' });
    expect(await sync(moved, 'In progress (#42)')).toBe('moved');
    expect(moved.calls.some((call) => call.method === 'updateFile')).toBe(false);

    // A push between reading and writing: the commit is not taken for the task's head.
    const raced = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'status1', parentSha: 'foreign' }
    });
    expect(await sync(raced, 'Implemented (#42)')).toBe('updated');

    const clean = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'status2', parentSha: 'abc' }
    });
    expect(await sync(clean, 'Verified (#42)')).toBe('updated');
    expect(await statusEvents()).toEqual([
      expect.objectContaining({ commitSha: null, branchMoved: 'foreign' }),
      expect.objectContaining({ commitSha: null, unverified: 'status1' }),
      expect.objectContaining({ commitSha: 'status2' })
    ]);
  });

  /**
   * A GitHub where the first status write lands on the branch on top of `base` but its answer is
   * lost, as when the process dies or the connection drops right after the write; or, with a 409
   * as `answer`, where another writer landed the same status first and this write was refused.
   */
  const lostStatusWrite = (base: string, answer = new Error('socket hang up')) => {
    const github = fakeGitHub({ branchHead: base });
    const draft = '# Settings title\n\nStatus: Draft\n';
    let head = base;
    let written = draft;
    let writes = 0;
    const port: GitHubPort & AdoptPort = {
      ...github.port,
      pushFacts: async (input) => ({ ...(await github.port.pushFacts(input)), headSha: head }),
      readFile: async ({ branch }) => ({
        text: branch === 'status1' || (branch !== base && head === 'status1') ? written : draft,
        sha: 'blob1'
      }),
      updateFile: async ({ text }) => {
        writes += 1;
        written = text;
        head = 'status1';
        throw answer;
      },
      commitChanges: async ({ sha }) =>
        sha === 'status1' ? { parents: [base], paths: [SPEC] } : { parents: [], paths: [] },
      pullRequest: async () => ({
        node_id: 'PR_42',
        state: 'open',
        merged: false,
        merged_by: null,
        merged_at: null,
        head: { sha: head }
      })
    };
    return { port, writes: () => writes };
  };

  test('a status commit whose answer was lost stands for the verified head on the next pass', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = lostStatusWrite('abc');

    expect(await finishVerifiedSpecs(pool, github.port, [taskId])).toEqual([
      { taskId, error: 'socket hang up' }
    ]);
    expect(await finishVerifiedSpecs(pool, github.port, [taskId])).toEqual([]);
    await finishVerifiedSpecs(pool, github.port, [taskId]);

    expect(github.writes()).toBe(1);
    expect(await expectedHead(pool, taskId)).toBe('status1');
    const events = await pool.query<{ type: string; commit: string | null }>(
      `select type, payload->>'commitSha' as commit from task_events where task_id = $1
         and type in ('spec_status_set', 'merge_held', 'awaiting_merge') order by id`,
      [taskId]
    );
    expect(events.rows).toEqual([
      { type: 'spec_status_set', commit: 'status1' },
      { type: 'awaiting_merge', commit: null }
    ]);
  });

  test('an Implemented status commit whose answer was lost is not taken in as a push from outside', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = lostStatusWrite('abc');
    await finishVerifiedSpecs(pool, github.port, [taskId]);

    // The next pass looks for outside pushes first and finds the status commit as the head.
    await adoptOutsidePushes(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'merging',
      headSha: 'abc'
    });
    expect(await expectedHead(pool, taskId)).toBe('status1');
    await finishVerifiedSpecs(pool, github.port, [taskId]);

    expect(github.writes()).toBe(1);
    const events = await pool.query<{ type: string }>(
      `select type from task_events where task_id = $1
         and type in ('merge_held', 'awaiting_merge') order by id`,
      [taskId]
    );
    expect(events.rows.map((row) => row.type)).toEqual(['awaiting_merge']);
  });

  test('a lost status commit is not recorded for a task that moved while GitHub was read', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = lostStatusWrite('abc');
    await finishVerifiedSpecs(pool, github.port, [taskId]);

    // A newer head is taken in while the pass reads the status commit on GitHub.
    const port: typeof github.port = {
      ...github.port,
      commitChanges: async (input) => {
        await pool.query(`update tasks set head_sha = 'newer' where id = $1`, [taskId]);
        return github.port.commitChanges(input);
      }
    };
    await adoptOutsidePushes(pool, port, [taskId]);

    const recorded = await pool.query(
      `select 1 from task_events where task_id = $1 and type = 'spec_status_set'
         and payload->>'commitSha' = 'status1'`,
      [taskId]
    );
    expect(recorded.rowCount).toBe(0);
  });

  test('an in-progress status commit whose answer was lost is taken when the catch-up opens the pull request', async () => {
    const github = lostStatusWrite('sha1');
    const agents = createFakePort(succeed);
    const taskId = await taskInReady(fakeGitHub(), agents);
    await tick({ pool, github: github.port, agents, publicUrl: PUBLIC_URL }, seeded.projectId);
    expect(await linkedPullRequest(taskId)).toBeNull();

    expect(await openMissingPullRequests(pool, github.port, [taskId], PUBLIC_URL)).toEqual([]);
    expect(await linkedPullRequest(taskId)).toBe(42);
    expect(github.writes()).toBe(1);
    expect(await expectedHead(pool, taskId)).toBe('status1');
  });

  test('an Implemented status another writer set first is recorded, not failed on', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = lostStatusWrite(
      'abc',
      new GitHubError(409, `/contents/${SPEC}`, 'is at status1')
    );

    expect(await finishVerifiedSpecs(pool, github.port, [taskId])).toEqual([]);

    expect(await expectedHead(pool, taskId)).toBe('status1');
    const events = await pool.query<{ type: string; commit: string | null }>(
      `select type, payload->>'commitSha' as commit from task_events where task_id = $1
         and type in ('spec_status_set', 'merge_held', 'awaiting_merge') order by id`,
      [taskId]
    );
    expect(events.rows).toEqual([
      { type: 'spec_status_set', commit: 'status1' },
      { type: 'awaiting_merge', commit: null }
    ]);
  });

  test('GitHub merges on its own only when the project allows it and the chooser chose it', async () => {
    const setAutoMerge = async (allowed: boolean) => {
      const config = Bun.YAML.parse(CONFIG_YAML) as Record<string, unknown>;
      await pool.query('update projects set config = $2 where id = $1', [
        seeded.projectId,
        JSON.stringify({ ...config, pull_request: { auto_merge: allowed } })
      ]);
    };
    const chooseMerge = (taskId: string, merge: 'auto' | 'person') =>
      pool.query(
        `update tasks set approval_plans = jsonb_set(approval_plans, '{verifying,merge}', $2::jsonb)
         where id = $1`,
        [taskId, JSON.stringify(merge)]
      );
    const userCalls: string[] = [];
    const onBehalf = {
      publicUrl: PUBLIC_URL,
      tokenFor: async () => ({ token: 't', login: 'antonio', userId: 1 }),
      asUser: {
        pullRequest: async () => ({
          node_id: 'PR',
          state: 'open',
          merged: false,
          head: { sha: 'abc' }
        }),
        reviews: async () => [],
        approve: async () => {
          userCalls.push('approve');
          return {};
        },
        mergeWhenReady: async () => {
          userCalls.push('mergeWhenReady');
          return 'auto_merge' as const;
        },
        requestCopilotReview: async () => {
          userCalls.push('requestCopilotReview');
          return 'requested' as const;
        }
      }
    };
    const types = async (taskId: string) =>
      (
        await pool.query<{ type: string }>(
          `select type from task_events where task_id = $1
             and type in ('github_approved', 'github_auto_merge', 'awaiting_merge') order by id`,
          [taskId]
        )
      ).rows.map((row) => row.type);
    const clean = () =>
      fakeGitHub({ branchHead: 'abc', written: { commitSha: 'abc2', parentSha: 'abc' } });

    // Allowed by the project but the chooser wants a person: approved, then left to a person.
    await setAutoMerge(true);
    const person = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, person, 42);
    await finishVerifiedSpecs(pool, clean().port, [person], onBehalf);
    expect(userCalls).toEqual(['approve']);
    expect(await types(person)).toEqual(['github_approved', 'awaiting_merge']);

    // The chooser chose auto and the project allows it: auto-merge on as the verifier.
    userCalls.length = 0;
    const auto = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, auto, 43);
    await chooseMerge(auto, 'auto');
    await finishVerifiedSpecs(pool, clean().port, [auto], onBehalf);
    await finishVerifiedSpecs(pool, clean().port, [auto], onBehalf);
    expect(userCalls).toEqual(['approve', 'mergeWhenReady']);
    expect(await types(auto)).toEqual(['github_approved', 'github_auto_merge']);

    // An auto-verified result: the app turns auto-merge on, once.
    const unchecked = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, unchecked, 44);
    await chooseMerge(unchecked, 'auto');
    await appendTaskEvent(pool, {
      taskId: unchecked,
      actor: { kind: 'engine' },
      type: 'auto_verified',
      payload: { subject: 'sha:abc' }
    });
    const app = clean();
    await finishVerifiedSpecs(pool, app.port, [unchecked]);
    await finishVerifiedSpecs(pool, app.port, [unchecked]);
    expect(app.calls.filter((call) => call.method === 'mergeWhenReady')).toHaveLength(1);
    expect(await types(unchecked)).toEqual(['github_auto_merge']);

    // The chooser chose auto but the project does not allow it: a person merges.
    await setAutoMerge(false);
    userCalls.length = 0;
    const off = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, off, 45);
    await chooseMerge(off, 'auto');
    await finishVerifiedSpecs(pool, clean().port, [off], onBehalf);
    expect(userCalls).toEqual(['approve']);
    expect(await types(off)).toEqual(['github_approved', 'awaiting_merge']);
  });

  test('turning auto-merge on asks for no second connection while it holds the task', async () => {
    const config = Bun.YAML.parse(CONFIG_YAML) as Record<string, unknown>;
    await pool.query('update projects set config = $2 where id = $1', [
      seeded.projectId,
      JSON.stringify({ ...config, pull_request: { auto_merge: true } })
    ]);
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await pool.query(
      `update tasks set approval_plans = jsonb_set(approval_plans, '{verifying,merge}', '"auto"')
       where id = $1`,
      [taskId]
    );
    await appendTaskEvent(pool, {
      taskId,
      actor: ENGINE,
      type: 'auto_verified',
      payload: { subject: 'sha:abc' }
    });
    // The one connection the task's row lock is held on, as when every other connection of the
    // pool waits on that same lock.
    const one = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 2000 });
    const github = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'abc2', parentSha: 'abc' }
    });
    try {
      expect(await finishVerifiedSpecs(one, github.port, [taskId])).toEqual([]);
    } finally {
      await one.end();
    }
    expect(github.calls.filter((call) => call.method === 'mergeWhenReady')).toHaveLength(1);
  });

  test.each([
    ['allowed', true],
    ['not allowed', false]
  ])(
    'a task sent back while it is approved, auto-merge %s, is neither auto-merged nor left to a person',
    async (_, allowed) => {
      const config = Bun.YAML.parse(CONFIG_YAML) as Record<string, unknown>;
      await pool.query('update projects set config = $2 where id = $1', [
        seeded.projectId,
        JSON.stringify({ ...config, pull_request: { auto_merge: allowed } })
      ]);
      const taskId = await createTaskInMerging(pool, seeded);
      await linkPullRequest(pool, taskId, 42);
      await pool.query(
        `update tasks set approval_plans = jsonb_set(approval_plans, '{verifying,merge}', '"auto"')
       where id = $1`,
        [taskId]
      );
      const userCalls: string[] = [];
      const onBehalf = {
        publicUrl: PUBLIC_URL,
        tokenFor: async () => ({ token: 't', login: 'antonio', userId: 1 }),
        asUser: {
          pullRequest: async () => ({
            node_id: 'PR',
            state: 'open',
            merged: false,
            head: { sha: 'abc' }
          }),
          reviews: async () => [],
          approve: async () => {
            userCalls.push('approve');
            // A review's webhook lands while GitHub takes the approval.
            await pool.query(`update tasks set stage = 'building' where id = $1`, [taskId]);
            return {};
          },
          mergeWhenReady: async () => {
            userCalls.push('mergeWhenReady');
            return 'auto_merge' as const;
          },
          requestCopilotReview: async () => 'requested' as const
        }
      };
      const github = fakeGitHub({
        branchHead: 'abc',
        written: { commitSha: 'abc2', parentSha: 'abc' }
      });

      await finishVerifiedSpecs(pool, github.port, [taskId], onBehalf);

      expect(userCalls).toEqual(['approve']);
      const { rows } = await pool.query<{ type: string }>(
        `select type from task_events where task_id = $1
         and type in ('github_approved', 'github_auto_merge', 'awaiting_merge') order by id`,
        [taskId]
      );
      expect(rows.map((row) => row.type)).toEqual(['github_approved']);
    }
  );

  test('two passes at once turn auto-merge on once', async () => {
    const config = Bun.YAML.parse(CONFIG_YAML) as Record<string, unknown>;
    await pool.query('update projects set config = $2 where id = $1', [
      seeded.projectId,
      JSON.stringify({ ...config, pull_request: { auto_merge: true } })
    ]);
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await pool.query(
      `update tasks set approval_plans = jsonb_set(approval_plans, '{verifying,merge}', '"auto"')
       where id = $1`,
      [taskId]
    );
    let second: Promise<unknown> | undefined;
    const merges: string[] = [];
    const github = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'abc2', parentSha: 'abc' }
    });
    const onBehalf = {
      publicUrl: PUBLIC_URL,
      tokenFor: async () => ({ token: 't', login: 'antonio', userId: 1 }),
      asUser: {
        pullRequest: async () => ({
          node_id: 'PR',
          state: 'open',
          merged: false,
          head: { sha: 'abc' }
        }),
        reviews: async () => [],
        approve: async () => ({}),
        mergeWhenReady: async () => {
          merges.push('mergeWhenReady');
          if (!second) {
            // Until the other pass waits for the task's row lock, past every check made before it.
            const holder = await rowLockHolder(pool, 'tasks');
            second = finishVerifiedSpecs(pool, github.port, [taskId], onBehalf);
            await untilWaitingOn(pool, holder);
          }
          return 'auto_merge' as const;
        },
        requestCopilotReview: async () => 'requested' as const
      }
    };

    expect(await finishVerifiedSpecs(pool, github.port, [taskId], onBehalf)).toEqual([]);
    expect(await second).toEqual([]);
    expect(merges).toEqual(['mergeWhenReady']);
  });

  test('a pull request already merged or closed on GitHub is neither approved nor left to a person to merge', async () => {
    const approvals: string[] = [];
    const onBehalf = {
      publicUrl: PUBLIC_URL,
      tokenFor: async () => ({ token: 't', login: 'antonio', userId: 1 }),
      asUser: {
        pullRequest: async () => ({
          node_id: 'PR',
          state: 'open',
          merged: false,
          head: { sha: 'abc' }
        }),
        reviews: async () => [],
        approve: async () => {
          approvals.push('approve');
          return {};
        },
        mergeWhenReady: async () => 'auto_merge' as const,
        requestCopilotReview: async () => 'requested' as const
      }
    };
    for (const prState of [
      { state: 'closed', merged: true },
      { state: 'closed', merged: false }
    ]) {
      const taskId = await createTaskInMerging(pool, seeded);
      await linkPullRequest(pool, taskId, 42);
      const github = fakeGitHub({ branchHead: 'abc', prState });
      expect(await finishVerifiedSpecs(pool, github.port, [taskId], onBehalf)).toEqual([]);
      const { rows } = await pool.query(
        `select 1 from task_events where task_id = $1
           and type in ('github_approved', 'github_approval_failed', 'merge_held', 'awaiting_merge')`,
        [taskId]
      );
      expect(rows).toEqual([]);
      expect((await loadTask(pool, taskId))?.task.stage).toBe('merging');
      // Its branch and threads are left as they are: no status commit, no thread resolved.
      expect(
        github.calls.filter(
          (call) => call.method === 'updateFile' || call.method === 'resolveReviewThreads'
        )
      ).toEqual([]);
    }
    expect(approvals).toEqual([]);
  });

  test('a task that fails to finish does not stop the others, and a refused token is recorded once', async () => {
    const broken = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, broken, 50);
    const fine = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, fine, 51);
    const { number } = (
      await pool.query<{ number: number }>('select number from tasks where id = $1', [broken])
    ).rows[0]!;
    const github = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'abc2', parentSha: 'abc' }
    });
    const port: GitHubPort = {
      ...github.port,
      readFile: (input) =>
        input.branch === branchForTask(number)
          ? Promise.reject(new Error('GitHub is down'))
          : github.port.readFile(input)
    };
    let refreshes = 0;
    const onBehalf = {
      publicUrl: PUBLIC_URL,
      tokenFor: async () => {
        refreshes += 1;
        throw new Error('the refresh was refused');
      },
      asUser: {} as OnBehalf['asUser']
    };

    expect(await finishVerifiedSpecs(pool, port, [broken, fine], onBehalf)).toEqual([
      { taskId: broken, error: 'GitHub is down' }
    ]);
    await finishVerifiedSpecs(pool, port, [fine], onBehalf);
    expect(refreshes).toBe(1);
    const events = await pool.query<{ type: string; error: string | null }>(
      `select type, payload->>'error' as error from task_events
       where task_id = $1 and type in ('github_approval_failed', 'awaiting_merge') order by id`,
      [fine]
    );
    expect(events.rows).toEqual([
      { type: 'github_approval_failed', error: 'the refresh was refused' },
      { type: 'awaiting_merge', error: null }
    ]);
  });

  /** An auto-verified task in merging whose project and chooser both want GitHub to merge. */
  const autoMergingTask = async () => {
    const config = Bun.YAML.parse(CONFIG_YAML) as Record<string, unknown>;
    await pool.query('update projects set config = $2 where id = $1', [
      seeded.projectId,
      JSON.stringify({ ...config, pull_request: { auto_merge: true } })
    ]);
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await pool.query(
      `update tasks set approval_plans = jsonb_set(approval_plans, '{verifying,merge}', '"auto"')
       where id = $1`,
      [taskId]
    );
    await appendTaskEvent(pool, {
      taskId,
      actor: { kind: 'engine' },
      type: 'auto_verified',
      payload: { subject: 'sha:abc' }
    });
    const types = async () =>
      (
        await pool.query<{ type: string }>(
          `select type from task_events where task_id = $1
             and type like any (array['github_auto_merge%', 'awaiting_merge']) order by id`,
          [taskId]
        )
      ).rows.map((row) => row.type);
    return { taskId, types };
  };

  test('an auto-merge that may or may not have been turned on is turned off before a person is asked', async () => {
    const { taskId, types } = await autoMergingTask();
    const github = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'abc2', parentSha: 'abc' },
      mergeFails: true
    });
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    expect(await types()).toEqual(['github_auto_merge_failed']);
    await cancelStaleAutoMerges(pool, github.port, seeded.projectId);
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    expect(await types()).toEqual([
      'github_auto_merge_failed',
      'github_auto_merge_cancelled',
      'awaiting_merge'
    ]);
    expect(github.calls.filter((call) => call.method === 'mergeWhenReady')).toHaveLength(1);
  });

  test('auto-merge turned off while a review bot comment settled is turned on again, once', async () => {
    const { taskId, types } = await autoMergingTask();
    const github = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'abc2', parentSha: 'abc' }
    });
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    // What the webhook records when it holds the merge for a bot's comment.
    await appendTaskEvent(pool, {
      taskId,
      actor: { kind: 'engine' },
      type: 'github_auto_merge_cancelled',
      payload: { pullRequest: 42 }
    });
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    expect(await types()).toEqual([
      'github_auto_merge',
      'github_auto_merge_cancelled',
      'github_auto_merge'
    ]);
    expect(github.calls.filter((call) => call.method === 'mergeWhenReady')).toHaveLength(2);
  });

  test('auto-merge held for a bot comment that lands during a pass stays off until the comment is dealt with', async () => {
    const config = Bun.YAML.parse(CONFIG_YAML) as Record<string, unknown>;
    await pool.query('update projects set config = $2 where id = $1', [
      seeded.projectId,
      JSON.stringify({
        ...config,
        pull_request: { auto_merge: true, review_bots: ['claude[bot]'] }
      })
    ]);
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await pool.query(
      `update tasks set approval_plans = jsonb_set(approval_plans, '{verifying,merge}', '"auto"')
       where id = $1`,
      [taskId]
    );
    let webhookLands = false;
    const merges: string[] = [];
    const onBehalf = {
      publicUrl: PUBLIC_URL,
      tokenFor: async () => {
        if (webhookLands) {
          webhookLands = false;
          // What the webhook records when a bot comments, after this pass checked for comments.
          await recordBotComment(pool, taskId, {
            commentId: 7,
            by: 'claude[bot]',
            body: 'Hm',
            updatedAt: null
          });
          await appendTaskEvent(pool, {
            taskId,
            actor: { kind: 'engine' },
            type: 'github_auto_merge_cancelled',
            payload: { pullRequest: 42 }
          });
        }
        return { token: 't', login: 'antonio', userId: 1 };
      },
      asUser: {
        pullRequest: async () => ({
          node_id: 'PR',
          state: 'open',
          merged: false,
          head: { sha: 'abc' }
        }),
        reviews: async () => [],
        approve: async () => ({}),
        mergeWhenReady: async () => {
          merges.push('mergeWhenReady');
          return 'auto_merge' as const;
        },
        requestCopilotReview: async () => 'requested' as const
      }
    };
    const github = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'abc2', parentSha: 'abc' }
    });
    const types = async () =>
      (
        await pool.query<{ type: string }>(
          `select type from task_events where task_id = $1
             and type like any (array['github_auto_merge%', 'awaiting_merge']) order by id`,
          [taskId]
        )
      ).rows.map((row) => row.type);

    await finishVerifiedSpecs(pool, github.port, [taskId], onBehalf);
    webhookLands = true;
    await finishVerifiedSpecs(pool, github.port, [taskId], onBehalf);
    expect(merges).toEqual(['mergeWhenReady']);
    expect(await types()).toEqual(['github_auto_merge', 'github_auto_merge_cancelled']);

    await markBotCommentsHandled(pool, taskId, [7]);
    await finishVerifiedSpecs(pool, github.port, [taskId], onBehalf);
    expect(merges).toEqual(['mergeWhenReady', 'mergeWhenReady']);
    expect(await types()).toEqual([
      'github_auto_merge',
      'github_auto_merge_cancelled',
      'github_auto_merge'
    ]);
  });

  test('auto-merge an older approval turned on is not turned on again', async () => {
    const { taskId, types } = await autoMergingTask();
    // How auto-merge was recorded before it had events of its own.
    await appendTaskEvent(pool, {
      taskId,
      actor: { kind: 'engine' },
      type: 'github_approved',
      payload: { merge: 'auto_merge' }
    });
    const github = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'abc2', parentSha: 'abc' }
    });
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    expect(github.calls.filter((call) => call.method === 'mergeWhenReady')).toHaveLength(0);
    expect(await types()).toEqual([]);
  });

  test('a push after the verification holds the pull request and turns auto-merge off', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const written = { commitSha: 'abc2', parentSha: 'abc' };
    await finishVerifiedSpecs(pool, fakeGitHub({ branchHead: 'abc', written }).port, [taskId]);
    // Auto-merge was on when someone pushed to the branch.
    await appendTaskEvent(pool, {
      taskId,
      actor: { kind: 'engine' },
      type: 'github_auto_merge',
      payload: { merge: 'auto_merge' }
    });
    const pushed = fakeGitHub({ branchHead: 'abc', written, prHead: 'later' });
    await finishVerifiedSpecs(pool, pushed.port, [taskId]);
    await finishVerifiedSpecs(pool, pushed.port, [taskId]);
    await cancelStaleAutoMerges(pool, pushed.port, seeded.projectId);
    await cancelStaleAutoMerges(pool, pushed.port, seeded.projectId);
    const held = await pool.query<{ type: string }>(
      `select type from task_events where task_id = $1
         and type in ('awaiting_merge', 'merge_held', 'github_auto_merge_cancelled') order by id`,
      [taskId]
    );
    expect(held.rows.map((row) => row.type)).toEqual([
      'awaiting_merge',
      'merge_held',
      'github_auto_merge_cancelled'
    ]);
    expect(pushed.calls.filter((call) => call.method === 'cancelAutoMerge')).toHaveLength(1);
  });

  test('a branch holding commits nobody verified is held from merging, not left to merge', async () => {
    const mergeEvents = async (taskId: string) =>
      (
        await pool.query<{ type: string }>(
          `select type from task_events where task_id = $1
             and type in ('awaiting_merge', 'merge_held') order by id`,
          [taskId]
        )
      ).rows.map((row) => row.type);

    const moved = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, moved, 42);
    const foreign = fakeGitHub({ branchHead: 'foreign' });
    await finishVerifiedSpecs(pool, foreign.port, [moved]);
    await finishVerifiedSpecs(pool, foreign.port, [moved]);
    expect(await mergeEvents(moved)).toEqual(['merge_held']);

    // A push raced Officina's own status commit: the branch still holds an unverified commit.
    const raced = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, raced, 43);
    await finishVerifiedSpecs(
      pool,
      fakeGitHub({ branchHead: 'abc', written: { commitSha: 'status1', parentSha: 'foreign' } })
        .port,
      [raced]
    );
    expect(await mergeEvents(raced)).toEqual(['merge_held']);

    const clean = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, clean, 44);
    await finishVerifiedSpecs(
      pool,
      fakeGitHub({ branchHead: 'abc', written: { commitSha: 'status2', parentSha: 'abc' } }).port,
      [clean]
    );
    expect(await mergeEvents(clean)).toEqual(['awaiting_merge']);
  });

  test('a head pushed from outside Officina is taken in and reviewed again, once', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    // While a build is still going its own push is not recorded yet: nothing is taken in.
    const { runId } = (await startRun(pool, {
      taskId,
      stage: 'merging',
      role: 'builder',
      agentVersion: 1,
      runner: 'managed_agents'
    })) as { ok: true; runId: string };
    const bot = fakeGitHub({ branchHead: 'bot1' });
    await adoptOutsidePushes(pool, bot.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'merging',
      headSha: 'abc'
    });
    await pool.query(`update runs set status = 'succeeded' where id = $1`, [runId]);

    await adoptOutsidePushes(pool, bot.port, [taskId]);
    await adoptOutsidePushes(pool, bot.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      headSha: 'bot1',
      reviews: {}
    });
    const pushed = await pool.query<{ payload: Record<string, unknown> }>(
      `select payload from task_events where task_id = $1 and type = 'pushed' order by id`,
      [taskId]
    );
    expect(pushed.rows.map((row) => row.payload)).toEqual([
      expect.not.objectContaining({ outside: true }),
      expect.objectContaining({ headSha: 'bot1', outside: true })
    ]);
    // The second pass found the head it had taken in and read nothing more.
    expect(bot.calls.filter((call) => call.method === 'pushFacts')).toHaveLength(1);
    // It left merging, so auto-merge is off even if a person turned it on, with no trail here.
    expect(bot.calls.filter((call) => call.method === 'cancelAutoMerge')).toHaveLength(1);
    const cancelled = await pool.query(
      `select 1 from task_events where task_id = $1 and type = 'github_auto_merge_cancelled'`,
      [taskId]
    );
    expect(cancelled.rowCount).toBe(1);
  });

  test('checks already red on a head taken in from outside send it back to the builder', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const bot = fakeGitHub({ branchHead: 'bot1', failed: ['GitHub Actions: failure'] });
    await adoptOutsidePushes(pool, bot.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'building',
      headSha: 'bot1'
    });
    const { number } = (
      await pool.query<{ number: number }>('select number from tasks where id = $1', [taskId])
    ).rows[0]!;
    // Only the suites that ran on the task's own branch count: a fork can hold the same commit.
    expect(bot.calls.find((call) => call.method === 'failedChecks')?.args[0]).toMatchObject({
      sha: 'bot1',
      branch: `officina/task-${number}`
    });
    const failed = await pool.query<{ details: string }>(
      `select payload->>'details' as details from task_events where task_id = $1 and type = 'ci_failed'`,
      [taskId]
    );
    expect(failed.rows.map((row) => row.details)).toEqual(['GitHub Actions: failure']);
  });

  test('a task whose outside push check fails is reported and the tasks after it are still checked', async () => {
    const broken = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, broken, 41);
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const bot = fakeGitHub({ branchHead: 'bot1' });
    const port: AdoptPort = {
      ...bot.port,
      pullRequest: async (input) => {
        if (input.pullRequest === 41) throw new Error('GitHub 502 on /pulls/41');
        return bot.port.pullRequest(input);
      }
    };
    expect(await adoptOutsidePushes(pool, port, [broken, taskId])).toEqual([
      { taskId: broken, error: 'GitHub 502 on /pulls/41' }
    ]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      headSha: 'bot1'
    });
  });

  test('a task whose bot comments fail to forward is reported and the tasks after it still get theirs', async () => {
    await pool.query(
      `update projects set config = jsonb_set(config, '{pull_request}', '{"review_bots": ["claude[bot]"]}')
       where id = $1`,
      [seeded.projectId]
    );
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await pool.query(
      `insert into task_events (task_id, actor, type, payload, created_at)
       values ($1, '{"kind":"engine"}', 'github_comment_seen', $2, now() - make_interval(secs => $3))`,
      [
        taskId,
        JSON.stringify({ commentId: 31, by: 'claude[bot]', body: 'One finding.' }),
        COMMENT_SETTLE_SECONDS + 60
      ]
    );
    // An id the database refuses fails that task's share of the pass, as a lost connection would.
    const failures = await forwardSettledComments(pool, fakeGitHub().port, ['not-a-task', taskId]);
    expect(failures.map((failure) => failure.taskId)).toEqual(['not-a-task']);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('building');
  });

  test('an update from the default branch with the same change keeps the verification, and merges as the new head', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const updated = fakeGitHub({ branchHead: 'upd1', sameChangeAs: ['upd1'] });
    await adoptOutsidePushes(pool, updated.port, [taskId]);
    await adoptOutsidePushes(pool, updated.port, [taskId]);
    // Nothing to review or verify again: the task keeps its stage and head.
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'merging',
      headSha: 'abc'
    });
    expect(await expectedHead(pool, taskId)).toBe('upd1');
    expect(await reviewedHead(pool, taskId, 'upd1')).toBe('abc');
    const carried = await pool.query<{ payload: Record<string, unknown> }>(
      `select payload from task_events where task_id = $1 and type = 'head_carried'`,
      [taskId]
    );
    expect(carried.rows.map((row) => row.payload)).toEqual([{ headSha: 'upd1', from: 'abc' }]);
    // Auto-merge pinned to the old commit goes off; the merge handoff runs again for the new one.
    expect(updated.calls.filter((call) => call.method === 'cancelAutoMerge')).toHaveLength(1);
    expect(updated.calls.some((call) => call.method === 'pushFacts')).toBe(false);
    await finishVerifiedSpecs(pool, updated.port, [taskId]);
    const handoff = await pool.query<{ type: string }>(
      `select type from task_events where task_id = $1
         and type in ('awaiting_merge', 'merge_held') order by id`,
      [taskId]
    );
    expect(handoff.rows.map((row) => row.type)).toEqual(['awaiting_merge']);
  });

  test('a carry at merging waits until GitHub confirms auto-merge off, and a push meanwhile wins', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await adoptOutsidePushes(
      pool,
      fakeGitHub({ branchHead: 'upd4', sameChangeAs: ['upd4'], cancelFails: true }).port,
      [taskId]
    );
    expect(await expectedHead(pool, taskId)).toBe('abc');
    // Compared at merging with head abc; the task moved on before the carry was written.
    expect(
      await recordHeadCarried(pool, {
        taskId,
        stage: 'reviewing',
        taskHead: 'abc',
        from: 'abc',
        headSha: 'upd4'
      })
    ).toBe(false);
    expect(
      await recordHeadCarried(pool, {
        taskId,
        stage: 'merging',
        taskHead: 'abc',
        from: 'old',
        headSha: 'upd4'
      })
    ).toBe(false);
    expect(await expectedHead(pool, taskId)).toBe('abc');
  });

  test('an update that changes a file of the change is reviewed and verified again', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await adoptOutsidePushes(pool, fakeGitHub({ branchHead: 'upd2' }).port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      headSha: 'upd2'
    });
  });

  test('checks red on a carried head send the work back', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const updated = fakeGitHub({
      branchHead: 'upd3',
      sameChangeAs: ['upd3'],
      failed: ['CI: failure']
    });
    await adoptOutsidePushes(pool, updated.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'building',
      headSha: 'abc'
    });
  });

  test("a review bot's comment reaches the builder once it stops changing, as it last read", async () => {
    await pool.query(
      `update projects set config = jsonb_set(config, '{pull_request}', '{"review_bots": ["claude[bot]"]}')
       where id = $1`,
      [seeded.projectId]
    );
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const seen = (by: string, body: string, secondsAgo: number, commentId = 31) =>
      pool.query(
        `insert into task_events (task_id, actor, type, payload, created_at)
         values ($1, '{"kind":"engine"}', 'github_comment_seen', $2, now() - make_interval(secs => $3))`,
        [taskId, JSON.stringify({ commentId, by, body }), secondsAgo]
      );
    // A minute past the window a comment must stay unchanged for.
    const settled = COMMENT_SETTLE_SECONDS + 60;
    const github = fakeGitHub();

    // A placeholder the bot just edited again is not settled yet.
    await seen('claude[bot]', 'Claude is working...', settled);
    await seen('claude[bot]', 'Two findings in the cache.', 0);
    await forwardSettledComments(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('merging');

    // Settled: forwarded with its last text only, and auto-merge off as it leaves merging.
    await seen('claude[bot]', 'Final: one finding.', settled);
    await seen('vercel[bot]', 'Preview ready.', settled, 32);
    await forwardSettledComments(pool, github.port, [taskId]);
    await forwardSettledComments(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({ stage: 'building', fixRounds: 1 });
    const forwarded = await pool.query<{ notes: string; comment: string }>(
      `select payload->>'notes' as notes, payload->>'githubCommentId' as comment from task_events
       where task_id = $1 and type = 'review_recorded' and payload->>'reviewer' = 'github'`,
      [taskId]
    );
    expect(forwarded.rows).toHaveLength(1);
    expect(forwarded.rows[0]!.comment).toBe('31');
    expect(forwarded.rows[0]!.notes).toContain('Final: one finding.');
    expect(forwarded.rows[0]!.notes).not.toContain('working');
    expect(forwarded.rows[0]!.notes).not.toContain('Preview ready');
    expect(github.calls.filter((call) => call.method === 'cancelAutoMerge')).toHaveLength(1);

    // The builder answers; each bot's next comment on that answer is left out, bot by bot.
    await applyCommand(pool, {
      taskId,
      command: { type: 'unchanged', note: 'The cache is fine.' },
      actor: { kind: 'agent', role: 'builder', version: 1 }
    });
    await seen('claude[bot]', 'Still one finding.', settled, 33);
    await forwardSettledComments(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    const handled = await pool.query(
      `select 1 from task_events where task_id = $1 and type = 'github_comment_handled'
         and payload->>'commentId' = '33'`,
      [taskId]
    );
    expect(handled.rowCount).toBe(1);
  });

  test('a review bot comment still settling holds the merge handoff until it is dealt with', async () => {
    await pool.query(
      `update projects set config = jsonb_set(config, '{pull_request}', '{"review_bots": ["claude[bot]"]}')
       where id = $1`,
      [seeded.projectId]
    );
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    await recordBotComment(pool, taskId, {
      commentId: 41,
      by: 'claude[bot]',
      body: 'Working...',
      updatedAt: null
    });
    const github = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'abc2', parentSha: 'abc' }
    });
    const awaiting = async () =>
      (
        await pool.query(
          `select 1 from task_events where task_id = $1 and type = 'awaiting_merge'`,
          [taskId]
        )
      ).rowCount;
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    expect(await awaiting()).toBe(0);
    await markBotCommentsHandled(pool, taskId, [41]);
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    expect(await awaiting()).toBe(1);
  });

  /** A review left on GitHub about `headSha`, as the webhook forwards it. */
  const reviewOnGitHub = (
    github: ReturnType<typeof fakeGitHub>,
    taskId: string,
    review: { reviewId: number; by: string; notes: string; overviewOnly: boolean }
  ) =>
    forwardFeedback(pool, github.port, {
      taskId,
      ref: { installationId: 99, repo: 'ViciApp/vici-app' },
      pullRequest: 42,
      by: review.by,
      headSha: 'abc',
      source: { reviewId: review.reviewId },
      review: { notes: review.notes, overviewOnly: review.overviewOnly }
    });

  const githubReviewCount = async (taskId: string) =>
    (
      await pool.query(
        `select 1 from task_events
         where task_id = $1 and type = 'review_recorded' and payload->>'reviewer' = 'github'`,
        [taskId]
      )
    ).rowCount;

  const block = (taskId: string) =>
    applyOrThrow(
      pool,
      taskId,
      { type: 'block', question: 'Which locale first?', askedOf: { role: 'maintainer' } },
      seeded.owner
    );

  const answer = (taskId: string) =>
    applyOrThrow(pool, taskId, { type: 'answer', text: 'English.' }, seeded.owner);

  test("a request for changes or a bot's inline comments left while the task is paused reach the builder once it is resumed", async () => {
    const reviews = [
      { reviewId: 21, by: 'alice', notes: 'Rename the flag before this lands.' },
      { reviewId: 22, by: 'coderabbitai[bot]', notes: '`src/a.ts:3`: Typo in the key.' }
    ];
    for (const review of reviews) {
      const taskId = await createTaskInMerging(pool, seeded);
      await linkPullRequest(pool, taskId, 42);
      const github = fakeGitHub({ branchHead: 'abc' });
      await applyOrThrow(pool, taskId, { type: 'pause' }, seeded.owner);
      expect(await reviewOnGitHub(github, taskId, { ...review, overviewOnly: false })).toEqual({
        ok: false,
        error: 'paused'
      });
      await forwardHeldReviews(pool, github.port, [taskId]);
      expect((await loadTask(pool, taskId))?.task).toMatchObject({
        stage: 'merging',
        paused: true
      });

      await applyOrThrow(pool, taskId, { type: 'resume' }, seeded.owner);
      await forwardHeldReviews(pool, github.port, [taskId]);
      expect((await loadTask(pool, taskId))?.task).toMatchObject({
        stage: 'building',
        fixRounds: 1
      });
      expect(await feedbackSinceLastPush(pool, taskId)).toEqual([review.notes]);
    }
  });

  test('a held review of a head the task no longer holds is dropped', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = fakeGitHub({ branchHead: 'new1' });
    await block(taskId);
    await reviewOnGitHub(github, taskId, {
      reviewId: 23,
      by: 'alice',
      notes: 'Rename the flag.',
      overviewOnly: false
    });
    await answer(taskId);
    const handled = async () =>
      (
        await pool.query<{ outcome: string }>(
          `select payload->>'outcome' as outcome from task_events
           where task_id = $1 and type = 'github_review_handled'`,
          [taskId]
        )
      ).rows;

    // The new head is not taken in yet: the review waits rather than send the old head back.
    await forwardHeldReviews(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('merging');
    expect(await handled()).toEqual([]);

    await adoptOutsidePushes(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      headSha: 'new1'
    });

    await forwardHeldReviews(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    expect(await handled()).toEqual([{ outcome: 'stale_head' }]);
    expect(await githubReviewCount(taskId)).toBe(0);
  });

  test("a held overview that repeats the bot's last answered overview is not sent back", async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = fakeGitHub({ branchHead: 'abc' });
    const overview = { by: 'copilot-pull-request-reviewer[bot]', overviewOnly: true };
    await reviewOnGitHub(github, taskId, { ...overview, reviewId: 24, notes: 'Check the index.' });
    await applyOrThrow(
      pool,
      taskId,
      { type: 'unchanged', note: 'The index is there.' },
      { kind: 'agent', role: 'builder', version: 1 }
    );
    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');

    await block(taskId);
    await reviewOnGitHub(github, taskId, { ...overview, reviewId: 25, notes: 'Check the index.' });
    await answer(taskId);
    await forwardHeldReviews(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('reviewing');
    expect(await githubReviewCount(taskId)).toBe(1);
  });

  test('a held review reaches the builder once, not on a later hold, delivery or pass', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = fakeGitHub({ branchHead: 'abc' });
    const review = { reviewId: 26, by: 'alice', notes: 'Rename the flag.', overviewOnly: false };
    await block(taskId);
    await reviewOnGitHub(github, taskId, review);
    await answer(taskId);
    await forwardHeldReviews(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task.stage).toBe('building');
    expect(await githubReviewCount(taskId)).toBe(1);

    await block(taskId);
    expect(await reviewOnGitHub(github, taskId, review)).toEqual({ ok: false, error: 'blocked' });
    await answer(taskId);
    await forwardHeldReviews(pool, github.port, [taskId]);
    await forwardHeldReviews(pool, github.port, [taskId]);
    expect(await githubReviewCount(taskId)).toBe(1);
    const held = await pool.query(
      `select 1 from task_events where task_id = $1 and type = 'github_review_held'`,
      [taskId]
    );
    expect(held.rowCount).toBe(1);
  });

  test('a review delivered twice while the task is blocked is kept once and reaches the builder once', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = fakeGitHub({ branchHead: 'abc' });
    const review = { reviewId: 28, by: 'alice', notes: 'Rename the flag.', overviewOnly: false };
    await block(taskId);
    expect(await reviewOnGitHub(github, taskId, review)).toEqual({ ok: false, error: 'blocked' });
    expect(await reviewOnGitHub(github, taskId, review)).toEqual({ ok: false, error: 'blocked' });
    const events = async (type: string) =>
      (
        await pool.query<{ payload: { outcome?: string } }>(
          'select payload from task_events where task_id = $1 and type = $2 order by id',
          [taskId, type]
        )
      ).rows.map((row) => row.payload);
    expect(await events('github_review_held')).toHaveLength(1);

    await answer(taskId);
    await forwardHeldReviews(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'building',
      fixRounds: 1
    });
    expect(await githubReviewCount(taskId)).toBe(1);
    expect(await feedbackSinceLastPush(pool, taskId)).toEqual([review.notes]);
    expect((await events('github_review_handled')).map((handled) => handled.outcome)).toEqual([
      'forwarded'
    ]);
  });

  test('a review already sent to the builder and delivered again during a hold is not kept', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = fakeGitHub({ branchHead: 'abc' });
    const review = { reviewId: 29, by: 'alice', notes: 'Rename the flag.', overviewOnly: false };
    expect(await reviewOnGitHub(github, taskId, review)).toEqual({ ok: true });

    await block(taskId);
    expect(await reviewOnGitHub(github, taskId, review)).toEqual({ ok: false, error: 'blocked' });
    const held = await pool.query(
      `select 1 from task_events where task_id = $1 and type = 'github_review_held'`,
      [taskId]
    );
    expect(held.rowCount).toBe(0);
  });

  test('a held review waits while its pull request is merged or closed', async () => {
    for (const prState of [
      { state: 'closed', merged: true },
      { state: 'closed', merged: false }
    ]) {
      const taskId = await createTaskInMerging(pool, seeded);
      await linkPullRequest(pool, taskId, 42);
      const github = fakeGitHub({ branchHead: 'abc', prState });
      await block(taskId);
      await reviewOnGitHub(github, taskId, {
        reviewId: 30,
        by: 'alice',
        notes: 'Rename the flag.',
        overviewOnly: false
      });
      await answer(taskId);
      await forwardHeldReviews(pool, github.port, [taskId]);
      expect((await loadTask(pool, taskId))?.task.stage).toBe('merging');
      expect(await githubReviewCount(taskId)).toBe(0);
      expect(await heldGitHubReviews(pool, taskId)).toHaveLength(1);
    }
  });

  test('a review while the task is not held records no hold', async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    expect(
      await reviewOnGitHub(fakeGitHub(), taskId, {
        reviewId: 27,
        by: 'alice',
        notes: 'Rename the flag.',
        overviewOnly: false
      })
    ).toEqual({ ok: true });
    const held = await pool.query(
      `select 1 from task_events where task_id = $1 and type = 'github_review_held'`,
      [taskId]
    );
    expect(held.rowCount).toBe(0);
  });

  test("Officina's own status commit on the verified head is not a push from outside", async () => {
    const taskId = await createTaskInMerging(pool, seeded);
    await linkPullRequest(pool, taskId, 42);
    const github = fakeGitHub({
      branchHead: 'abc',
      written: { commitSha: 'abc2', parentSha: 'abc' }
    });
    await finishVerifiedSpecs(pool, github.port, [taskId]);
    await adoptOutsidePushes(pool, github.port, [taskId]);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'merging',
      headSha: 'abc'
    });
  });

  test('repeated invalid results fail the run and ask a maintainer', async () => {
    const taskId = await taskInSpeccing();
    const bad = { outcome: 'specced' };
    const agents = createFakePort(() => [
      toolUse(bad),
      toolUse(bad),
      toolUse(bad),
      idle('end_turn')
    ]);
    const result = await runAgentStep(
      { pool, github: fakeGitHub().port, agents, publicUrl: PUBLIC_URL },
      taskId,
      'spec'
    );
    expect(result.status).toBe('blocked');
    const stored = await loadTask(pool, taskId);
    expect(stored?.task).toMatchObject({
      stage: 'speccing',
      blocked: { askedOf: { role: 'maintainer' } }
    });
  });

  test('a spec step that proposes a split stores it as the version people read, with nothing planned', async () => {
    const taskId = await taskInSpeccing();
    const split = {
      why: 'Two purposes: the settings title and a new settings page.',
      subtasks: [
        { title: 'Rename the settings title', scope: 'The copy only.', paths: [COPY], after: [] },
        {
          title: 'Add the settings page',
          scope: 'The new page, after the copy.',
          paths: ['src/routes/settings/+page.svelte', COPY],
          after: [1]
        }
      ]
    };
    const agents = createFakePort(() => [
      toolUse({ outcome: 'split', ...split, userVisible: true }),
      idle('requires_action'),
      idle('end_turn')
    ]);
    const deps = { pool, github: fakeGitHub().port, agents, publicUrl: PUBLIC_URL };
    expect(await runAgentStep(deps, taskId, 'spec')).toEqual({ status: 'applied' });

    const brief = (agents.sent[0]!.events[0] as { text: string }).text;
    expect(brief).toContain('## Size limit');
    expect(brief).toContain('than its lane allows: green 600, standard 800, red 800.');
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'spec_review',
      specVersion: 1,
      splitProposed: true
    });
    const version = await pool.query(
      'select body, split, predicted_paths from spec_versions where task_id = $1',
      [taskId]
    );
    expect(version.rows).toEqual([
      {
        body: splitMarkdown(split),
        split,
        predicted_paths: [COPY, 'src/routes/settings/+page.svelte']
      }
    ]);
    expect(await runAgentStep(deps, taskId, 'chooser')).toEqual({
      status: 'skipped',
      reason: 'not_due'
    });
  });

  test('after people picked Split, the spec agent is told so and one spec goes back to it', async () => {
    const taskId = await taskInSpeccing();
    await appendTaskEvent(pool, {
      taskId,
      actor: seeded.owner,
      type: 'split_asked',
      payload: {}
    });
    const split = {
      outcome: 'split',
      why: 'Too large for one change.',
      userVisible: true,
      subtasks: [
        { title: 'Rename the title', scope: 'The copy.', paths: [COPY] },
        { title: 'Add the page', scope: 'The page.', paths: ['src/page.svelte'], after: [1] }
      ]
    };
    const agents = createFakePort(() => [
      toolUse(RESULTS.spec),
      idle('requires_action'),
      toolUse(split),
      idle('requires_action'),
      idle('end_turn')
    ]);
    const deps = { pool, github: fakeGitHub().port, agents, publicUrl: PUBLIC_URL };
    expect(await runAgentStep(deps, taskId, 'spec')).toEqual({ status: 'applied' });

    const brief = (agents.sent[0]!.events[0] as { text: string }).text;
    expect(brief).toContain('a maintainer picked Split: submit `split`');
    expect(JSON.stringify(agents.sent)).toContain('submit `split`, not one spec');
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'spec_review',
      splitProposed: true
    });
    // Once a spec version is posted, the pick is spent.
    expect(await specShapeFor(pool, taskId)).toBeNull();
  });

  test('a step already running is not started twice', async () => {
    const taskId = await taskInSpeccing();
    await startRun(pool, {
      taskId,
      stage: 'speccing',
      role: 'spec',
      agentVersion: 1,
      runner: 'managed_agents'
    });
    const agents = createFakePort(succeed);
    expect(
      await runAgentStep(
        { pool, github: fakeGitHub().port, agents, publicUrl: PUBLIC_URL },
        taskId,
        'spec'
      )
    ).toEqual({ status: 'skipped', reason: 'already_running' });
    expect(agents.sessions).toHaveLength(0);
  });

  test('a result for work that changed during the run is discarded', async () => {
    const taskId = await taskInSpeccing();
    const agents = createFakePort(() => [
      async () => {
        await applyCommand(pool, {
          taskId,
          command: { type: 'cancel', reason: 'not needed' },
          actor: seeded.owner
        });
      },
      toolUse(RESULTS.spec),
      idle('end_turn')
    ]);
    const result = await runAgentStep(
      { pool, github: fakeGitHub().port, agents, publicUrl: PUBLIC_URL },
      taskId,
      'spec'
    );
    expect(result).toEqual({ status: 'discarded', reason: 'conflict' });
    expect((await loadTask(pool, taskId))?.task.stage).toBe('cancelled');
    expect((await pool.query('select 1 from spec_versions')).rowCount).toBe(0);
  });

  test("a reviewer's approval of a head replaced during its run does not count for the new head", async () => {
    const github = fakeGitHub();
    const deps = {
      pool,
      github: github.port,
      agents: createFakePort(succeed),
      publicUrl: PUBLIC_URL
    };
    const taskId = await taskInReady(github, deps.agents);
    await tick(deps, seeded.projectId);
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      headSha: 'sha1'
    });

    // While the spec reviewer reads sha1, a push from outside Officina replaces it with sha2.
    const agents = createFakePort(() => [
      async () => {
        await applyOrThrow(
          pool,
          taskId,
          {
            type: 'outside_push',
            headSha: 'sha2',
            changedPaths: [COPY],
            addedPaths: [],
            catalogPages: {},
            diffLines: 3
          },
          { kind: 'engine' }
        );
      },
      toolUse(RESULTS.reviewer_spec),
      idle('end_turn')
    ]);
    expect(await runAgentStep({ ...deps, agents }, taskId, 'reviewer_spec')).toEqual({
      status: 'discarded',
      reason: 'conflict'
    });
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'reviewing',
      headSha: 'sha2',
      reviews: {}
    });
  });

  test("a chooser's plan for a spec revised during its run is not attached to the new version", async () => {
    const taskId = await taskInSpeccing();
    const deps = {
      pool,
      github: fakeGitHub().port,
      agents: createFakePort(succeed),
      publicUrl: PUBLIC_URL
    };
    await runAgentStep(deps, taskId, 'spec');
    expect((await loadTask(pool, taskId))?.task).toMatchObject({
      stage: 'spec_review',
      specVersion: 1
    });

    // While the chooser plans version 1, the owner sends it back and the spec writer posts version 2.
    const agents = createFakePort(() => [
      async () => {
        await applyOrThrow(
          pool,
          taskId,
          { type: 'request_changes', note: 'Cover Italian too.' },
          seeded.owner
        );
        await applyOrThrow(
          pool,
          taskId,
          { type: 'post_spec', predictedPaths: [COPY], userVisible: true },
          { kind: 'agent', role: 'spec', version: 1 }
        );
      },
      toolUse(RESULTS.chooser),
      idle('end_turn')
    ]);
    expect(await runAgentStep({ ...deps, agents }, taskId, 'chooser')).toEqual({
      status: 'discarded',
      reason: 'conflict'
    });
    const { task } = (await loadTask(pool, taskId))!;
    expect(task).toMatchObject({ stage: 'spec_review', specVersion: 2 });
    expect(task.approvalPlans.spec_review).toBeUndefined();
  });

  test('a step that is not due starts nothing', async () => {
    const { task } = await createTask(pool, {
      projectId: seeded.projectId,
      title: 'Early',
      requesterId: seeded.ownerId
    });
    const agents = createFakePort(succeed);
    expect(
      await runAgentStep(
        { pool, github: fakeGitHub().port, agents, publicUrl: PUBLIC_URL },
        task.id,
        'spec'
      )
    ).toEqual({ status: 'skipped', reason: 'not_due' });
    expect(agents.sessions).toHaveLength(0);
  });

  test('an unexpected failure blocks the task instead of being retried forever', async () => {
    const taskId = await taskInSpeccing();
    const broken = {
      ...fakeGitHub().port,
      installationToken: async () => {
        throw new Error('connection refused');
      }
    } as GitHubPort;
    const deps = { pool, github: broken, agents: createFakePort(succeed), publicUrl: PUBLIC_URL };

    await expect(runAgentStep(deps, taskId, 'spec')).rejects.toThrow('connection refused');
    const stored = await loadTask(pool, taskId);
    expect(stored?.task.blocked?.question).toContain(
      'The spec step failed unexpectedly: connection refused'
    );
    expect(await runAgentStep(deps, taskId, 'spec')).toEqual({
      status: 'skipped',
      reason: 'not_due'
    });
    expect((await runStatuses(taskId)).map((run) => run.status)).toEqual(['failed']);
  });
});
