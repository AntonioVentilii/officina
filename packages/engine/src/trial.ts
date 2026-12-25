import {
  NO_USAGE,
  TASK_BRANCH_PREFIX,
  errorText,
  type ProjectConfig,
  type RunUsage
} from '@officina/core';
import type { StoredTaskContext } from '@officina/db';
import type { RepoRef } from '@officina/github';
import {
  executeRun,
  measureSession,
  readSession,
  syncByName,
  type AgentDefinition,
  type AgentModel,
  type AgentVersionRef,
  type ManagedAgentsPort,
  type RunOutcome,
  type RunReport,
  type RunnerRole,
  type SessionMeasure
} from '@officina/runner';
import { buildBrief } from './brief';
import { chooseModel, type StepModel } from './model-choice';
import { revokeRunToken } from './live-runs';
import { bodyProblems, readPrTemplate } from './pr-template';
import type { GitHubPort } from './step';
import { taskBriefFields } from './step-session';
import { titleProblems } from './validators';

/**
 * A trial replays the first build of a past task on the commit it started from, so what a build
 * costs can be measured on known work. It writes only its own agent and its own branch, and
 * records nothing on the board: the task, its runs and its costs stay as they were. Its spend is
 * the workspace's like any other session's.
 */
export type TrialGitHub = Pick<GitHubPort, 'runToken' | 'revokeToken' | 'refSnapshot' | 'readFile'>;

export class TrialError extends Error {}

export interface TrialInput {
  readonly context: StoredTaskContext;
  readonly config: ProjectConfig;
  readonly definition: AgentDefinition;
  /** The model and effort it runs at: what a first build of the task gets today. */
  readonly model: AgentModel & { readonly reason: string };
  /** The full sha of the default branch's commit the original build started from. */
  readonly base: string;
  /** Which trial of this task it is, so a repeat gets a branch of its own. */
  readonly attempt: number;
  readonly budgetCents: number;
}

export interface TrialPlan {
  readonly task: number;
  readonly base: string;
  readonly branch: string;
  readonly agentName: string;
  readonly model: AgentModel & { readonly reason: string };
  readonly budgetCents: number;
  readonly brief: string;
}

export interface TrialReport extends Omit<TrialPlan, 'brief'> {
  readonly agent: AgentVersionRef;
  readonly sessionId: string;
  readonly outcome: RunOutcome;
  readonly usage: RunUsage;
  /** `null` when the API did not answer once the session had stopped. */
  readonly measure: SessionMeasure | null;
  /** Refs other than the trial's branch that moved while it ran: none, unless something else pushed. */
  readonly otherRefsMoved: readonly string[];
  /** Whether GitHub took the run token back once the session stopped. */
  readonly tokenRevoked: boolean;
  /**
   * What a person must look at before trusting the trial or leaving it: a token still valid, a ref
   * moved besides the trial's own. The token can push anywhere, so a stray push is found here, after
   * the fact, as the production ref check finds it.
   */
  readonly problems: readonly string[];
}

/**
 * Under the prefix every build's branch must carry, but never `branchForTask`'s name, which is the
 * only one the engine and the webhooks take for a task's own: a trial's push is nobody's build.
 */
export const trialBranch = (taskNumber: number, attempt: number): string =>
  `${TASK_BRANCH_PREFIX}trial-task-${taskNumber}-${attempt}`;

/**
 * The model a first build of the task gets today, as `chooseModel` picks it with nothing pushed
 * yet and the tier a maintainer forced on the task, if any, so a trial measures what production would run rather than the role's default.
 */
export const firstBuildChoice = (
  context: StoredTaskContext,
  config: ProjectConfig,
  predictedPaths: readonly string[]
): StepModel =>
  chooseModel({
    role: 'builder',
    lane: context.task.lane,
    guards: context.task.guards,
    paths: predictedPaths,
    diffLines: null,
    strongPaths: config.models.strongPaths,
    fixRounds: 0,
    failedAttempts: 0,
    forcedTier: context.task.forcedModel
  });

const FULL_SHA = /^[0-9a-f]{40}$/;

const trialSection = (base: string): string =>
  `## Trial replay\n\nThis build replays a past task to measure how it is built. The workspace holds the default branch at commit \`${base}\`: create the task branch from that commit, and do not fetch, merge or rebase onto a newer default branch.`;

export const repoRefOf = (context: StoredTaskContext): RepoRef => {
  if (context.installationId === null)
    throw new TrialError('the project has no GitHub installation');
  return { installationId: context.installationId, repo: context.repo };
};

const environmentOf = (context: StoredTaskContext): string => {
  if (context.environmentId === null) throw new TrialError('the project has no agent environment');
  return context.environmentId;
};

/** One trial session: what it runs, on which agent and model, and the repository it mounts. */
export interface TrialSession {
  readonly context: StoredTaskContext;
  readonly definition: AgentDefinition;
  readonly role: RunnerRole;
  readonly brief: string;
  readonly model: AgentModel;
  /** What its token may do: write for a build, read for every other role. */
  readonly permissions: Parameters<TrialGitHub['runToken']>[1];
  readonly title: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly checkout: { readonly branch: string; readonly commit?: string };
  readonly budgetCents: number;
  readonly validate?: Parameters<typeof executeRun>[1]['validate'];
}

/**
 * Runs one trial session on its trial agent, synced first, with a token minted for it alone, so
 * revoking it once the session stops takes nothing from anyone else; whether GitHub took it back
 * is reported, never assumed.
 */
export const runTrialSession = async (
  deps: {
    readonly github: Pick<TrialGitHub, 'runToken' | 'revokeToken'>;
    readonly agents: ManagedAgentsPort;
  },
  session: TrialSession
): Promise<{ agent: AgentVersionRef; report: RunReport; tokenRevoked: boolean }> => {
  const { context } = session;
  const agent = await syncByName(deps.agents, session.definition);
  // Resolved before the token is minted: a throw past that point would leave the token unrevoked.
  const environmentId = environmentOf(context);
  const token = await deps.github.runToken(repoRefOf(context), session.permissions);
  let tokenRevoked = false;
  let sessionId: string | null = null;
  const report = await executeRun(deps.agents, {
    role: session.role,
    brief: session.brief,
    session: {
      agentId: agent.id,
      agentVersion: agent.version,
      model: { id: session.model.id, effort: session.model.effort },
      environmentId,
      title: session.title,
      metadata: session.metadata,
      repository: { url: `https://github.com/${context.repo}`, token, ...session.checkout },
      budgetCents: session.budgetCents
    },
    onSessionCreated: (id) => {
      sessionId = id;
    },
    validate: session.validate
  })
    .catch(async (error: unknown): Promise<RunReport> => {
      if (sessionId === null) throw error;
      // Nobody listens to it any more, so it must not go on spending.
      await deps.agents.send(sessionId, [{ type: 'user.interrupt' }]).catch(() => {});
      const reason = `the session could not be followed: ${errorText(error)}`;
      return { sessionId, usage: NO_USAGE, outcome: { kind: 'failed', reason } };
    })
    .finally(async () => {
      tokenRevoked = await revokeRunToken(deps.github, token);
    });
  return { agent, report, tokenRevoked };
};

/** What a session took, or `null` with what to do about it when the API does not answer. */
export const measureTrial = async (
  agents: ManagedAgentsPort,
  sessionId: string
): Promise<{ measure: SessionMeasure | null; problems: string[] }> => {
  try {
    return { measure: measureSession(await readSession(agents, sessionId)), problems: [] };
  } catch (error) {
    const problem = `the session was not measured (${errorText(error)}): run trial-measure --session ${sessionId}`;
    return { measure: null, problems: [problem] };
  }
};

/** What a person must do about a run token GitHub would not take back. */
export const tokenProblems = (tokenRevoked: boolean): string[] =>
  tokenRevoked
    ? []
    : ['GitHub did not take the run token back: revoke it, or wait the hour it lasts'];

/** What a trial would run, read without writing anything or starting a session. */
export const planTrialBuild = async (
  github: Pick<TrialGitHub, 'readFile'>,
  input: TrialInput
): Promise<TrialPlan & { readonly prTemplate: Awaited<ReturnType<typeof readPrTemplate>> }> => {
  const { context, config, definition, base } = input;
  if (!FULL_SHA.test(base)) throw new TrialError('the base must be a full commit sha');
  if (context.latestSpec === null) throw new TrialError(`task #${context.number} has no spec`);
  const branch = trialBranch(context.number, input.attempt);
  const prTemplate = await readPrTemplate(github, repoRefOf(context), {
    path: config.docs.prTemplate,
    branch: base
  });
  const brief = buildBrief({
    ...taskBriefFields(context, config),
    role: 'builder',
    taskBranch: branch,
    requestThread: [],
    feedback: [],
    firstRound: true,
    prTemplate: prTemplate?.path ?? null,
    changedPaths: []
  });
  return {
    task: context.number,
    base,
    branch,
    agentName: definition.name,
    model: input.model,
    budgetCents: input.budgetCents,
    brief: `${brief}\n\n${trialSection(base)}`,
    prTemplate
  };
};

/** The refs that differ between two snapshots of one kind, by name. */
const movedRefs = (
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>
): string[] =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((name) => before[name] !== after[name])
    .sort();

/**
 * Runs a trial: refuses a branch already taken (each attempt gets its own), syncs the trial
 * builder, runs the build on the base commit with a run token revoked at the end, and measures the
 * session once it has stopped. Once a session exists the trial always reports: whatever fails after
 * that is among its problems.
 */
export const runTrialBuild = async (
  deps: { readonly github: TrialGitHub; readonly agents: ManagedAgentsPort },
  input: TrialInput
): Promise<TrialReport> => {
  const { github, agents } = deps;
  const { context, config } = input;
  const ref = repoRefOf(context);
  const { brief, prTemplate, ...plan } = await planTrialBuild(github, input);
  const before = await github.refSnapshot(ref);
  if (before.branches[plan.branch] !== undefined) {
    throw new TrialError(`${plan.branch} already exists: run the trial with the next --attempt`);
  }
  const { agent, report, tokenRevoked } = await runTrialSession(deps, {
    context,
    definition: input.definition,
    role: 'builder',
    brief,
    model: input.model,
    permissions: { contents: 'write' },
    title: `Officina trial #${context.number} builder ${input.attempt}`,
    metadata: { task_id: context.task.id, base: input.base },
    checkout: { branch: context.defaultBranch, commit: input.base },
    budgetCents: input.budgetCents,
    validate: (output) => [
      ...titleProblems(config.pullRequest.titlePattern)(output),
      ...bodyProblems(prTemplate)(output)
    ]
  });
  const after = await github.refSnapshot(ref).catch(() => null);
  const otherRefsMoved = after
    ? [
        ...movedRefs(before.branches, after.branches).filter((name) => name !== plan.branch),
        ...movedRefs(before.tags, after.tags).map((tag) => `tag ${tag}`)
      ]
    : [];
  const measured = await measureTrial(agents, report.sessionId);
  return {
    ...plan,
    agent,
    sessionId: report.sessionId,
    outcome: report.outcome,
    usage: report.usage,
    measure: measured.measure,
    otherRefsMoved,
    tokenRevoked,
    problems: [
      ...tokenProblems(tokenRevoked),
      ...(after ? [] : ['the refs could not be read once the trial ended: check what moved']),
      ...measured.problems,
      ...otherRefsMoved.map((name) => `${name} moved while the trial ran: check who moved it`)
    ]
  };
};
