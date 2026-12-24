import {
  branchForTask,
  ENGINE,
  errorText,
  isBuildRole,
  nextAgentRoles,
  NO_USAGE,
  type Actor,
  type RunUsage,
  type Task
} from '@officina/core';
import { applyCommand, finishRun } from '@officina/db';
import { type GitHubClient } from '@officina/github';
import {
  describeOutcome,
  type ManagedAgentsPort,
  type ModelResolver,
  type RunnerRole,
  type RunReport
} from '@officina/runner';
import type { Pool, PoolClient } from 'pg';
import { claimStep, type ClaimedStep, type SkipReason } from './claim';
import type { SyncGitHubPort } from './finish-verified';
import { runLearnerStep } from './learner';
import { applyResult, roleOutputOf, sameWork, type StepOutcome } from './step-apply';
import { withRunToken, type Ended, type LiveRuns } from './live-runs';
import { guardRefs, recordStartingRefs } from './step-refs';
import {
  gatherInputs,
  runSession,
  RunStoppedError,
  type ReviewHead,
  type StepInputs
} from './step-session';

export type GitHubPort = Pick<
  GitHubClient,
  | 'installationToken'
  | 'runToken'
  | 'revokeToken'
  | 'openPullRequest'
  | 'refSnapshot'
  | 'refActivity'
  | 'appBotLogin'
  | 'isPullRequestMerge'
  | 'isOnBranch'
  | 'failedChecks'
> &
  SyncGitHubPort;

export interface EngineDependencies {
  readonly pool: Pool;
  readonly github: GitHubPort;
  readonly agents: ManagedAgentsPort;
  /** The id behind each model tier; without one, the pinned ids (`PINNED_RESOLVER`). */
  readonly models?: ModelResolver | undefined;
  /** Where people open a task, e.g. `https://officina.example`; task links in pull requests use it. */
  readonly publicUrl: string;
  /** Officina's own role prompts, so the learner's edits to them can be checked before people see them. */
  readonly promptsDir?: string | undefined;
  /** The sessions and run tokens of this process, for a shutdown to stop (`createLiveRuns`). */
  readonly liveRuns?: LiveRuns | undefined;
}

export type StepResult =
  | { readonly status: 'applied' }
  | { readonly status: 'blocked'; readonly reason: string }
  | { readonly status: 'discarded'; readonly reason: string }
  | { readonly status: 'skipped'; readonly reason: SkipReason };

/** Asks a maintainer; with a `guard`, only while the task is still in the state it allows. */
const blockTask = (
  pool: Pool,
  taskId: string,
  question: string,
  guard?: (task: Task, client: PoolClient) => Promise<boolean>
) =>
  applyCommand(pool, {
    taskId,
    command: { type: 'block', question, askedOf: { role: 'maintainer' } },
    actor: ENGINE,
    ...(guard ? { guard } : {})
  });

/** One claimed run of a role on a task, and what every phase of the step reads. */
export interface Step extends ClaimedStep {
  readonly deps: EngineDependencies;
  readonly taskId: string;
  readonly role: RunnerRole;
  readonly actor: Actor;
  readonly taskBranch: string;
  readonly builds: boolean;
}

/**
 * Asks a maintainer and fails the run with what it left, so the scheduler does not retry it. Only
 * on the work the run saw, as for a result: a build a member took over is not blocked by the run
 * it replaced. Blocked first, while the run is still in progress, as the guard requires.
 */
const failAndBlock = async (
  step: Step,
  run: { readonly usage: RunUsage; readonly result: unknown },
  question: string,
  reason: string
): Promise<StepResult> => {
  const blocked = await blockTask(
    step.deps.pool,
    step.taskId,
    question,
    sameWork(step.context.task, step.runId)
  );
  await finishRun(step.deps.pool, step.runId, { status: 'failed', ...run });
  return blocked.ok ? { status: 'blocked', reason } : { status: 'discarded', reason };
};

/** The result to apply, or why the run left none: no valid result, or a push to the wrong branch. */
const outcomeOf = async (
  step: Step,
  report: RunReport
): Promise<StepOutcome | { readonly reason: string; readonly result: unknown }> => {
  const { outcome, usage } = report;
  if (outcome.kind !== 'result') return { reason: describeOutcome(outcome), result: outcome };
  const roleOutput = await roleOutputOf(step, outcome.output);
  if ('wrongBranch' in roleOutput) {
    const reason = `it pushed to ${roleOutput.wrongBranch} instead of ${step.taskBranch}`;
    return { reason, result: outcome.output };
  }
  return { output: outcome.output, roleOutput, usage };
};

/** A reviewer's pull request whose head is not the one Officina took in goes to a maintainer, unreviewed. */
const refuseReviewHead = (step: Step, head: Extract<ReviewHead, { differingHead: object }>) =>
  failAndBlock(
    step,
    { usage: NO_USAGE, result: { reviewHead: head } },
    `Pull request #${head.pullRequest} has head \`${head.differingHead.pullRequestHead}\`, not \`${head.differingHead.expected}\`, the head Officina took in for review, so the ${step.role} agent did not review it. Answer this question to check the head again and retry the review, or cancel the task.`,
    'the pull request head is not the head under review'
  );

/**
 * From the session to the applied result, for a run already claimed. `reported` hears what the
 * session used as soon as it ends or throws, so a failure still records that.
 */
const runClaimed = async (step: Step, reported: (usage: RunUsage) => void): Promise<StepResult> => {
  const inputs = await gatherInputs(step);
  if (inputs.reviewHead?.differingHead) return refuseReviewHead(step, inputs.reviewHead);
  return runWithInputs(step, inputs, reported);
};

type EndedSession = Ended<RunReport>;

/** Applies what the session left, or asks a person when it left nothing usable. */
const settle = async (step: Step, session: EndedSession, usage: RunUsage): Promise<StepResult> => {
  // A deploy is no question for a person: the task stays due, and the next boot runs the step again.
  if (session.stopped && session.value.outcome.kind !== 'result') {
    const error = 'the engine shut down while this run was in progress';
    await finishRun(step.deps.pool, step.runId, { status: 'failed', usage, result: { error } });
    return { status: 'discarded', reason: error };
  }
  const outcome = await outcomeOf(step, session.value);
  if ('reason' in outcome) {
    return failAndBlock(
      step,
      { usage, result: outcome.result },
      `The ${step.role} agent could not complete its step: ${outcome.reason}.`,
      outcome.reason
    );
  }
  return applyResult(step, outcome);
};

/** The session and what follows it, once the step's inputs allow a run. */
const runWithInputs = async (
  step: Step,
  inputs: StepInputs,
  reported: (usage: RunUsage) => void
): Promise<StepResult> => {
  // Before the token is minted: nothing can push until then, and nothing is left to revoke if
  // reading the refs fails.
  const refsBefore = step.builds ? await recordStartingRefs(step, Date.now()) : null;
  let session: EndedSession;
  let usage: RunUsage = NO_USAGE;
  const onUsage = (used: RunUsage) => {
    usage = used;
    reported(used);
  };
  try {
    const sessionInputs = {
      ...inputs,
      taskBranchHead: refsBefore?.refs.branches[step.taskBranch] ?? null
    };
    session = await withRunToken(step, (token, live) =>
      runSession(step, sessionInputs, { token, live, onUsage })
    );
  } catch (error) {
    // A session that throws may have pushed somewhere too, and its retry starts from the refs as
    // they are then: they are checked now or never.
    const result = { error: errorText(error) };
    const moved = refsBefore ? await guardRefs(step, refsBefore, { usage, result }) : null;
    if (moved) return moved;
    throw error;
  }
  // Checked whatever the run reported: a failed run may still have pushed somewhere.
  const moved = refsBefore
    ? await guardRefs(step, refsBefore, {
        usage,
        result: { outcome: session.value.outcome }
      })
    : null;
  return moved ?? settle(step, session, usage);
};

/** Runs one agent role for one task, from claiming the run to applying (or discarding) its result. */
export const runAgentStep = async (
  deps: EngineDependencies,
  taskId: string,
  role: RunnerRole
): Promise<StepResult> => {
  if (role === 'learner') return runLearnerStep(deps, taskId);
  const claimed = await claimStep(deps.pool, {
    taskId,
    role,
    isDue: (context) => nextAgentRoles(context.task).includes(role)
  });
  if (!claimed.ok) return { status: 'skipped', reason: claimed.reason };
  const step: Step = {
    ...claimed.step,
    deps,
    taskId,
    role,
    actor: { kind: 'agent', role, version: claimed.step.agent.version },
    taskBranch: branchForTask(claimed.step.context.number),
    builds: isBuildRole(role)
  };
  let usage: RunUsage = NO_USAGE;
  try {
    return await runClaimed(step, (used) => (usage = used));
  } catch (error) {
    if (error instanceof RunStoppedError) {
      // Failed already, by whoever stopped it, with the reason recorded on the run: only what its
      // session used is missing there.
      await finishRun(deps.pool, step.runId, { status: 'failed', usage, result: {} });
      return { status: 'discarded', reason: error.message };
    }
    const message = errorText(error);
    // Blocking stops the scheduler from retrying a step that fails the same way every time;
    // answering the question retries it. Blocked first, while the run is still in progress.
    await blockTask(
      deps.pool,
      taskId,
      `The ${role} step failed unexpectedly: ${message}. Answer this question to retry it.`,
      sameWork(step.context.task, step.runId)
    ).catch(() => {});
    await finishRun(deps.pool, step.runId, {
      status: 'failed',
      usage,
      result: { error: message }
    });
    throw error;
  }
};
