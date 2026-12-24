import { isModelTier, MODEL_TIERS, parseProjectConfig } from '@officina/core';
import {
  findTaskIdByNumber,
  loadRun,
  loadTaskContext,
  predictedPaths,
  resolveProjectId,
  tasksBuildingSince
} from '@officina/db';
import {
  ROLE_TRIAL_BUDGET_CENTS,
  TrialError,
  firstBuildChoice,
  planRoleTrial,
  planTrialBuild,
  roleTrialChoice,
  runRoleTrial,
  runTrialBuild,
  trialRoleOf,
  type RoleTrialInput,
  type RoleTrialPlan,
  type RoleTrialReport,
  type TrialGitHub,
  type TrialPlan,
  type TrialReport
} from '@officina/engine';
import {
  PROMPTS_DIR,
  measureSession,
  readSession,
  trialAgent,
  type ManagedAgentsPort,
  type TierModels,
  type SessionMeasure
} from '@officina/runner';
import type { Pool } from 'pg';
import { z } from 'zod';
import { need, taskNumber } from './cli-flags';

interface TrialBuildInput {
  readonly repo?: string | undefined;
  readonly number: number;
  readonly base: string;
  readonly attempt: number;
  readonly budgetCents: number;
  readonly promptsDir: string;
  readonly models: TierModels;
}

/** A task's context and its project's parsed config, as every trial starts from them. */
const taskOf = async (pool: Pool, taskId: string | null, name: string) => {
  const context = taskId ? await loadTaskContext(pool, taskId) : null;
  if (!taskId || !context) throw new TrialError(`${name} not found`);
  const config = parseProjectConfig(context.rawConfig);
  if (!config.ok) throw new TrialError("the project's config does not parse");
  return { taskId, context, config: config.config };
};

const trialInput = async (pool: Pool, input: TrialBuildInput) => {
  const projectId = await resolveProjectId(pool, input.repo);
  if (!projectId) throw new TrialError('project not found: pass --repo <owner/name>');
  const { taskId, context, config } = await taskOf(
    pool,
    await findTaskIdByNumber(pool, projectId, input.number),
    `task #${input.number}`
  );
  const definition = await trialAgent(input.promptsDir, input.models, 'builder');
  const choice = firstBuildChoice(context, config, await predictedPaths(pool, taskId));
  const model = { id: input.models[choice.tier], effort: choice.effort, reason: choice.reason };
  return {
    projectId,
    trial: { ...input, context, config, definition, model }
  };
};

/** What a trial would run, its brief included, with nothing written and nothing spent. */
const planTrial = async (
  pool: Pool,
  github: Pick<TrialGitHub, 'readFile'>,
  input: TrialBuildInput
): Promise<TrialPlan> => {
  const { prTemplate: _template, ...plan } = await planTrialBuild(
    github,
    (await trialInput(pool, input)).trial
  );
  return plan;
};

/**
 * Runs a trial, refused while a build of the project is running: its ref check would take the
 * trial's push for its own. Nothing stops the scheduler from starting one meanwhile, so the builds
 * that ran beside the trial are asked again once it ends and named among its problems; the
 * workflow has a person pause the project's tasks first.
 */
const runTrial = async (
  pool: Pool,
  deps: { readonly github: TrialGitHub; readonly agents: ManagedAgentsPort },
  input: TrialBuildInput
): Promise<TrialReport> => {
  const { projectId, trial } = await trialInput(pool, input);
  const started = new Date();
  const building = await tasksBuildingSince(pool, projectId, started);
  if (building.length > 0) {
    throw new TrialError(
      `wait for the builds of ${numbers(building)} to end: their ref check would count the trial's push`
    );
  }
  const report = await runTrialBuild(deps, trial);
  const beside = await tasksBuildingSince(pool, projectId, started);
  return {
    ...report,
    problems: [
      ...report.problems,
      ...(beside.length > 0
        ? [`builds of ${numbers(beside)} ran beside the trial: their ref check may have held them`]
        : [])
    ]
  };
};

const numbers = (tasks: readonly number[]): string => tasks.map((n) => `#${n}`).join(', ');

/** The flags the trial commands read, as the command line gave them. */
export interface TrialFlags {
  readonly repo?: string | undefined;
  readonly number?: string | undefined;
  readonly base?: string | undefined;
  readonly attempt?: string | undefined;
  readonly 'budget-usd'?: string | undefined;
  readonly session?: string | undefined;
  readonly 'run-id'?: string | undefined;
  readonly tier?: string | undefined;
  readonly run?: boolean | undefined;
}

/** Which attempt at a build is replayed, the first when the flag is left out. */
const attemptOf = (value: string | undefined): number => {
  const attempt = Number(value ?? '1');
  if (!Number.isInteger(attempt) || attempt < 1)
    throw new TrialError('--attempt must be a positive whole number');
  return attempt;
};

/** A dollar amount such as `0.50` or `8`, in whole cents, as a session budget takes it. */
const centsOf = (value: string): number => {
  const dollars = Number(value);
  const cents = Math.round(dollars * 100);
  if (!Number.isFinite(dollars) || cents < 1)
    throw new TrialError('--budget-usd must be a dollar amount of at least 0.01');
  return cents;
};

const tierOf = (value: string | undefined) => {
  if (value === undefined) return null;
  if (!isModelTier(value)) throw new TrialError(`--tier is one of ${MODEL_TIERS.join(', ')}`);
  return value;
};

/** The past run a role trial replays, with the task it ran on and the model the trial runs at. */
const roleTrialInput = async (
  pool: Pool,
  flags: TrialFlags,
  models: TierModels
): Promise<RoleTrialInput> => {
  const runId = need(flags['run-id'], 'run-id');
  const run = z.uuid().safeParse(runId).success ? await loadRun(pool, runId) : null;
  if (!run) throw new TrialError(`run ${runId} not found`);
  const role = trialRoleOf(run);
  const { context, config } = await taskOf(pool, run.taskId, `the task of run ${runId}`);
  const choice = roleTrialChoice(role, tierOf(flags.tier));
  return {
    run,
    role,
    context,
    config,
    definition: await trialAgent(PROMPTS_DIR, models, role),
    model: { ...choice, id: models[choice.tier] },
    budgetCents:
      flags['budget-usd'] === undefined ? ROLE_TRIAL_BUDGET_CENTS : centsOf(flags['budget-usd'])
  };
};

const TRIAL_COMMANDS = ['trial-build', 'trial-role', 'trial-measure'] as const;
type TrialCommand = (typeof TRIAL_COMMANDS)[number];

export const isTrialCommand = (command: string | undefined): command is TrialCommand =>
  (TRIAL_COMMANDS as readonly (string | undefined)[]).includes(command);

interface TrialDeps {
  readonly agents: ManagedAgentsPort;
  readonly github: () => TrialGitHub;
  readonly models: () => Promise<TierModels>;
}

/** `trial-role`: the plan of a past run's replay without `--run`, the replay itself with it. */
const roleTrial = async (
  pool: Pool,
  deps: TrialDeps,
  flags: TrialFlags
): Promise<RoleTrialPlan | RoleTrialReport> => {
  const input = await roleTrialInput(pool, flags, await deps.models());
  return flags.run
    ? runRoleTrial(
        { pool, github: deps.github(), agents: deps.agents, promptsDir: PROMPTS_DIR },
        input
      )
    : planRoleTrial(pool, input);
};

/**
 * `trial-build` and `trial-role` (a plan without `--run`, the run itself with it) and
 * `trial-measure`, from the command line's flags. The clients are built only for the command that
 * needs them.
 */
export const trialCommand = async (
  pool: Pool,
  deps: TrialDeps,
  command: TrialCommand,
  flags: TrialFlags
): Promise<TrialPlan | TrialReport | RoleTrialPlan | RoleTrialReport | SessionMeasure> => {
  if (command === 'trial-measure') {
    return measureSession(await readSession(deps.agents, need(flags.session, 'session')));
  }
  if (command === 'trial-role') return roleTrial(pool, deps, flags);
  const input = {
    repo: flags.repo,
    number: taskNumber(need(flags.number, 'number'), 'number'),
    base: need(flags.base, 'base'),
    attempt: attemptOf(flags.attempt),
    budgetCents: centsOf(need(flags['budget-usd'], 'budget-usd')),
    promptsDir: PROMPTS_DIR,
    models: await deps.models()
  };
  return flags.run
    ? runTrial(pool, { github: deps.github(), agents: deps.agents }, input)
    : planTrial(pool, deps.github(), input);
};
