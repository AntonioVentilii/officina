import { branchForTask, REVIEWER_ROLES, type ModelTier, type ProjectConfig } from '@officina/core';
import {
  isLearningRewriteRun,
  listProjectMemberProfiles,
  listSpecVersions,
  listTaskComments,
  listTaskEvents,
  type RunRow,
  type StoredTaskContext
} from '@officina/db';
import {
  measureSession,
  readSession,
  type AgentDefinition,
  type AgentModel,
  type ManagedAgentsPort,
  type SessionMeasure
} from '@officina/runner';
import type { Pool } from 'pg';
import { taskAsOf, upTo, type TaskAsOf } from './as-of';
import { buildBrief, listsChangedPaths } from './brief';
import { learnerBrief, learningProblems } from './learner';
import { chooseModel, type StepModel } from './model-choice';
import { chooserContextOf, gateAt, readOnlyChecks, taskBriefFields } from './step-session';
import { TrialError, repoRefOf, runTrialSession, tokenProblems, type TrialGitHub } from './trial';

/**
 * A role trial replays one past run of a small role on the brief it had then, so its result can be
 * set beside the one it gave. The roles write no files: the trial mounts the repository read-only
 * and records nothing on the board, the task or its runs.
 */
export const TRIAL_ROLES = ['interviewer', 'chooser', 'reviewer_spec', 'learner'] as const;
export type TrialRole = (typeof TRIAL_ROLES)[number];

const isTrialRole = (role: string): role is TrialRole =>
  (TRIAL_ROLES as readonly string[]).includes(role);

/** The role of a past run a trial may replay; any other is refused. */
export const trialRoleOf = (run: Pick<RunRow, 'id' | 'role'>): TrialRole => {
  if (!isTrialRole(run.role)) {
    throw new TrialError(
      `run ${run.id} is a ${run.role} run: a role trial replays ${TRIAL_ROLES.join(', ')}`
    );
  }
  return run.role;
};

/**
 * The model a role trial runs at: the role's own (`ROLE_MODELS`), or the tier asked for, which keeps
 * the role's effort as a maintainer's forced tier does.
 */
export const roleTrialChoice = (role: TrialRole, tier: ModelTier | null): StepModel => {
  const choice = chooseModel({
    role,
    lane: null,
    guards: [],
    paths: [],
    diffLines: null,
    strongPaths: [],
    fixRounds: 0,
    failedAttempts: 0,
    forcedTier: tier
  });
  return tier ? { ...choice, reason: 'chosen for the trial' } : choice;
};

export interface RoleTrialInput {
  readonly run: RunRow;
  readonly role: TrialRole;
  /** The task as it stands today; what the run saw is read back from its history. */
  readonly context: StoredTaskContext;
  readonly config: ProjectConfig;
  readonly definition: AgentDefinition;
  readonly model: AgentModel & { readonly tier: ModelTier; readonly reason: string };
  readonly budgetCents: number;
}

export interface RoleTrialPlan {
  readonly runId: string;
  readonly role: TrialRole;
  readonly task: number;
  readonly stage: string;
  /** The moment replayed: when the run started. */
  readonly asOf: Date;
  readonly agentName: string;
  readonly model: RoleTrialInput['model'];
  readonly budgetCents: number;
  /** What is mounted: the commit the run saw on the task branch, or else the branch's head today. */
  readonly repository: { readonly branch: string; readonly commit: string | null };
  /** What the brief or the mount could not rebuild exactly as the run saw it. */
  readonly caveats: readonly string[];
  readonly brief: string;
}

export interface RoleTrialReport extends Omit<RoleTrialPlan, 'brief'> {
  readonly sessionId: string;
  /** The trial's `submit_result`, or how its session ended without one. */
  readonly result: unknown;
  /** The replayed run, its result as the runs table stores it. */
  readonly original: Pick<RunRow, 'status' | 'model' | 'costCents' | 'sessionId' | 'result'>;
  readonly measure: SessionMeasure;
  readonly tokenRevoked: boolean;
  readonly problems: readonly string[];
}

export interface RoleTrialDeps {
  readonly pool: Pool;
  readonly github: Pick<TrialGitHub, 'runToken' | 'revokeToken' | 'readFile'>;
  readonly agents: ManagedAgentsPort;
  /** Officina's role prompts, so a learner's edit to one is checked as production checks it. */
  readonly promptsDir: string;
}

interface Replay {
  readonly plan: RoleTrialPlan;
  readonly members: Awaited<ReturnType<typeof listProjectMemberProfiles>>;
  readonly task: TaskAsOf;
}

const CONFIG_CAVEAT =
  "the project's config is today's: its lanes, approvals and paths may differ from the run's";

/** What the step would have read for the run, as its task's history stood when it started. */
const historyOf = async (pool: Pool, input: RoleTrialInput, asOf: Date) => {
  const taskId = input.context.task.id;
  const [events, comments, specs, members] = await Promise.all([
    listTaskEvents(pool, taskId),
    listTaskComments(pool, taskId),
    listSpecVersions(pool, taskId),
    listProjectMemberProfiles(pool, input.context.projectId)
  ]);
  return {
    task: taskAsOf(events, asOf),
    comments: upTo(comments, asOf).map((comment) => comment.body),
    spec: upTo(specs, asOf).at(-1) ?? null,
    members
  };
};

type History = Awaited<ReturnType<typeof historyOf>>;

/** The task as the step read it then, for the production brief to be built from. */
const contextAsOf = (context: StoredTaskContext, history: History): StoredTaskContext => ({
  ...context,
  task: {
    ...context.task,
    lane: history.task.lane,
    userVisible: history.task.userVisible,
    approvalPlans: history.task.approvalPlans,
    headSha: history.task.headSha,
    specVersion: history.spec?.version ?? 0
  },
  latestSpec: history.spec?.body ?? null
});

const REVIEWERS: ReadonlySet<string> = new Set(REVIEWER_ROLES);

/** The production step's brief for the role, on the task as it stood. */
const stepBrief = (input: RoleTrialInput, history: History): string => {
  const { role, config, run } = input;
  const context = contextAsOf(input.context, history);
  const gate = gateAt(run.stage);
  return buildBrief({
    ...taskBriefFields(context, config),
    role,
    taskBranch: branchForTask(context.number),
    requestThread: history.comments,
    feedback: [],
    firstRound: history.task.headSha === null,
    prTemplate: null,
    changedPaths: listsChangedPaths(role, gate) ? history.task.pushedPaths : [],
    chooser:
      role === 'chooser'
        ? chooserContextOf(context.task, config, gate, history.members)
        : undefined,
    questionsAsked: history.task.interviewQuestions,
    // Linking a pull request records no task event, so the one linked when the run started is unknown.
    reviewHead:
      REVIEWERS.has(role) && history.task.headSha !== null
        ? { sha: history.task.headSha, pullRequest: null }
        : undefined
  });
};

/** Production mounts the task branch once it holds a head, except for the learner. */
const mountOf = (input: RoleTrialInput, history: History): RoleTrialPlan['repository'] =>
  input.role !== 'learner' && history.task.headSha !== null
    ? { branch: branchForTask(input.context.number), commit: history.task.headSha }
    : { branch: input.context.defaultBranch, commit: null };

const ROLE_CAVEATS: Readonly<Record<TrialRole, (input: RoleTrialInput) => string | null>> = {
  interviewer: ({ context }) =>
    context.task.stage === 'request'
      ? null
      : "the title is today's: the interviewer renames a task when it completes the request",
  chooser: () => "the project's members, their roles and domains are today's",
  reviewer_spec: () =>
    'the brief does not name the pull request the head was checked against: linking one records no task event, so the one linked when the run started is not known',
  learner: () =>
    "the earlier learnings show today's status, and the members their names today, not as they were then"
};

const caveatsOf = (input: RoleTrialInput, history: History, mount: RoleTrialPlan['repository']) =>
  [
    CONFIG_CAVEAT,
    mount.commit === null
      ? `the repository is \`${mount.branch}\` as it is today: the commit it held then was not recorded`
      : null,
    history.spec === null && input.role !== 'interviewer'
      ? 'no spec version was stored before the run started'
      : null,
    ROLE_CAVEATS[input.role](input)
  ].filter((caveat): caveat is string => caveat !== null);

const replayOf = async (pool: Pool, input: RoleTrialInput): Promise<Replay> => {
  const { run, role, context, config } = input;
  if (role === 'learner' && (await isLearningRewriteRun(pool, run.id))) {
    throw new TrialError(
      `run ${run.id} rewrote a learning's edit: a role trial replays a look back`
    );
  }
  const asOf = run.startedAt ?? run.createdAt;
  const history = await historyOf(pool, input, asOf);
  const brief =
    role === 'learner'
      ? ((await learnerBrief({ pool }, context.task.id, config, asOf)) ?? '')
      : stepBrief(input, history);
  const repository = mountOf(input, history);
  return {
    plan: {
      runId: run.id,
      role,
      task: context.number,
      stage: run.stage,
      asOf,
      agentName: input.definition.name,
      model: input.model,
      budgetCents: input.budgetCents,
      repository,
      caveats: caveatsOf(input, history, repository),
      brief
    },
    members: history.members,
    task: history.task
  };
};

/** What a role trial would run, its brief included, read without writing anything. */
export const planRoleTrial = async (pool: Pool, input: RoleTrialInput): Promise<RoleTrialPlan> =>
  (await replayOf(pool, input)).plan;

/** The checks production holds the role's result to, so problems go back to the agent alike. */
const checksOf = (deps: RoleTrialDeps, input: RoleTrialInput, replay: Replay) =>
  input.role === 'learner'
    ? learningProblems({
        deps,
        repoRef: repoRefOf(input.context),
        branch: input.context.defaultBranch,
        config: input.config
      })
    : readOnlyChecks(input.role, gateAt(input.run.stage), {
        members: replay.members,
        questionsAsked: replay.task.interviewQuestions,
        specShape: null
      });

/**
 * Runs a role trial: syncs the role's trial agent and runs the session on a token that can only
 * read, revoked once it stops, then measures it and sets its result beside the original's.
 */
export const runRoleTrial = async (
  deps: RoleTrialDeps,
  input: RoleTrialInput
): Promise<RoleTrialReport> => {
  const { run, role, context } = input;
  const replay = await replayOf(deps.pool, input);
  const { brief, ...plan } = replay.plan;
  const { report, tokenRevoked } = await runTrialSession(deps, {
    context,
    definition: input.definition,
    role,
    brief,
    model: input.model,
    permissions: { contents: 'read' },
    title: `Officina trial #${context.number} ${role}`,
    metadata: { task_id: context.task.id, replays: run.id },
    checkout:
      plan.repository.commit === null
        ? { branch: plan.repository.branch }
        : { branch: plan.repository.branch, commit: plan.repository.commit },
    budgetCents: input.budgetCents,
    validate: checksOf(deps, input, replay)
  });
  const { outcome } = report;
  return {
    ...plan,
    sessionId: report.sessionId,
    result: outcome.kind === 'result' ? outcome.output : outcome,
    original: {
      status: run.status,
      model: run.model,
      costCents: run.costCents,
      sessionId: run.sessionId,
      result: run.result
    },
    measure: measureSession(await readSession(deps.agents, report.sessionId)),
    tokenRevoked,
    problems: tokenProblems(tokenRevoked)
  };
};
