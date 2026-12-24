import {
  REVIEWER_ROLES,
  type AgentOutput,
  type Gate,
  type ProjectConfig,
  type SpecShape,
  type Task
} from '@officina/core';
import {
  answersToBuild,
  type AnsweredQuestion,
  appendRunEvent,
  changesAskedOfPlan,
  countInterviewQuestions,
  expectedHead,
  feedbackSinceLastPush,
  latestPushedPaths,
  listProjectMemberProfiles,
  listTaskComments,
  setRunExternalId,
  specShapeFor,
  unansweredGitHubReviews,
  type StoredTaskContext,
  type UnansweredGitHubReview
} from '@officina/db';
import { executeRun, type RunnerRole } from '@officina/runner';
import { buildBrief, listsChangedPaths } from './brief';
import type { ChooserContext } from './brief-chooser';
import { carriedReviewNotes } from './github-feedback';
import { runBudgetCents } from './spend';
import type { LiveRun } from './live-runs';
import { bodyProblems, readPrTemplate, type PrTemplate } from './pr-template';
import type { Step } from './step';
import { modelForStep } from './step-model';
import {
  interviewProblems,
  planProblems,
  reviewProblems,
  shapeProblems,
  titleProblems
} from './validators';

/**
 * The head a reviewer reviews (`task.headSha`), with the pull request's head when that is not the
 * head Officina expects it to have; such a head is handed to a person and never reviewed.
 */
export type ReviewHead =
  | { readonly sha: string; readonly pullRequest: number | null; readonly differingHead: null }
  | {
      readonly sha: string;
      readonly pullRequest: number;
      readonly differingHead: { readonly pullRequestHead: string; readonly expected: string };
    };

/** What the step gathered before the session that its checks and its follow-up still need. */
export interface StepInputs {
  readonly members: Awaited<ReturnType<typeof listProjectMemberProfiles>>;
  readonly questionsAsked: number;
  /** For the spec agent: the shape its spec must take, when it is not its own call. */
  readonly specShape: SpecShape | null;
  /** For a build: the GitHub reviews whose answer is not posted yet, which this round answers. */
  readonly githubReviews: readonly UnansweredGitHubReview[];
  /** The template a build writes its pull request body in, `null` when there is none to read. */
  readonly prTemplate: PrTemplate | null;
  /** For a reviewer of a recorded head, the head it reviews; `null` for every other step. */
  readonly reviewHead: ReviewHead | null;
}

/** What the session needs besides the step's inputs: the task branch's head as the run starts. */
export interface SessionInputs extends StepInputs {
  /** Read from the refs a build run starts from; `null` when the branch does not exist yet, or for a role that does not build. */
  readonly taskBranchHead: string | null;
}

/**
 * Whether the session works on the task branch: a review of the head Officina took in, or a build
 * whenever the branch already holds work, such as a head the size check held without taking it in.
 */
const onTaskBranch = (step: Step, inputs: SessionInputs): boolean =>
  step.role !== 'spec' && (step.context.task.headSha !== null || inputs.taskBranchHead !== null);

const REVIEWERS: ReadonlySet<RunnerRole> = new Set(REVIEWER_ROLES);

/** The head a reviewer reviews, checked against the pull request's head when one is linked. */
const reviewHeadOf = async (step: Step): Promise<ReviewHead | null> => {
  const { task, pullRequest } = step.context;
  if (!REVIEWERS.has(step.role) || task.headSha === null) return null;
  const sha = task.headSha;
  if (pullRequest === null) return { sha, pullRequest, differingHead: null };
  const [opened, expected] = await Promise.all([
    step.deps.github.pullRequest({ ...step.repoRef, pullRequest }),
    expectedHead(step.deps.pool, step.taskId)
  ]);
  const standing = expected ?? sha;
  if (opened.head.sha === standing) return { sha, pullRequest, differingHead: null };
  return {
    sha,
    pullRequest,
    differingHead: { pullRequestHead: opened.head.sha, expected: standing }
  };
};

export const gatherInputs = async (step: Step): Promise<StepInputs> => ({
  members:
    step.role === 'chooser'
      ? await listProjectMemberProfiles(step.deps.pool, step.context.projectId)
      : [],
  questionsAsked:
    step.role === 'interviewer' ? await countInterviewQuestions(step.deps.pool, step.taskId) : 0,
  specShape: step.role === 'spec' ? await specShapeFor(step.deps.pool, step.taskId) : null,
  githubReviews: step.builds ? await unansweredGitHubReviews(step.deps.pool, step.taskId) : [],
  prTemplate: step.builds
    ? await readPrTemplate(step.deps.github, step.repoRef, {
        path: step.config.docs.prTemplate,
        branch: step.context.defaultBranch
      })
    : null,
  reviewHead: await reviewHeadOf(step)
});

/** The gate a run at this stage plans or reviews for: the spec's, or the result's after it. */
export const gateAt = (stage: string): Gate =>
  stage === 'spec_review' ? 'spec_review' : 'verifying';

const gateOf = (step: Step) => gateAt(step.context.task.stage);

/** What the chooser decides from, read off the task as it stands. */
export const chooserContextOf = (
  task: Pick<Task, 'lane' | 'userVisible' | 'approvalPlans' | 'requesterId'>,
  config: ProjectConfig,
  gate: Gate,
  members: StepInputs['members']
): ChooserContext => {
  const lane = task.lane ?? 'standard';
  return {
    gate,
    lane,
    userVisible: task.userVisible,
    lanePolicy: config.lanes[lane].approvals[gate],
    previousPlan: task.approvalPlans[gate] ?? null,
    members,
    requesterName:
      members.find((member) => member.id === task.requesterId)?.name ?? 'a former member',
    autoMergeAllowed: config.pullRequest.autoMerge
  };
};

/** What every brief on a task says about the task and its project, whatever the role and round. */
export const taskBriefFields = (context: StoredTaskContext, config: ProjectConfig) => ({
  taskNumber: context.number,
  title: context.title,
  repo: context.repo,
  defaultBranch: context.defaultBranch,
  docsEntry: config.docs.entry,
  specTemplate: config.docs.specTemplate,
  specVersion: context.task.specVersion,
  spec: context.latestSpec,
  verify: config.verify,
  protectedPaths: config.lanes.red.paths,
  confidentialPaths: config.guards.confidential,
  prTitlePattern: config.pullRequest.titlePattern
});

const briefHeadOf = (head: ReviewHead | null) =>
  head ? { sha: head.sha, pullRequest: head.pullRequest } : undefined;

const askedDuringBuild = ({ question, answer }: AnsweredQuestion): string =>
  `Asked during the build:\n\n${question}\n\nAnswer:\n\n${answer}`;

/**
 * The thread as the spec agent and the interviewer read it. The plan written before, sent back or
 * to be split, follows it with what people asked to change and what the build asked them: each session
 * starts anew, and none of it is whole in the thread.
 */
const requestThreadOf = async (step: Step): Promise<string[]> => {
  const { pool } = step.deps;
  const { latestSpec, task } = step.context;
  const comments = (await listTaskComments(pool, step.taskId)).map((comment) => comment.body);
  if (latestSpec === null) return comments;
  const changes = await changesAskedOfPlan(pool, step.taskId);
  return [
    ...comments,
    `The plan before this one, version ${task.specVersion}:\n\n${latestSpec}`,
    ...changes.map((note) => `What they asked to change in it:\n\n${note}`),
    ...(await answersToBuild(pool, step.taskId, 'plan')).map(askedDuringBuild)
  ];
};

/**
 * What a build round starts from: the reviews and checks to answer, and the answers it asked for. A
 * push holds what was asked before it, but a build that starts again from the default branch, its
 * pull request closed and its branch gone, has none of it: it reads all people asked since the plan.
 */
const buildNotesOf = async (step: Step, inputs: SessionInputs): Promise<string[]> => {
  const { pool } = step.deps;
  const onBranch = onTaskBranch(step, inputs);
  const answers = await answersToBuild(pool, step.taskId, onBranch ? 'last_build' : 'plan');
  const unread = inputs.githubReviews.filter((review) => !review.carried);
  return [
    ...inputs.githubReviews.filter((review) => review.carried).map(carriedReviewNotes),
    ...(onBranch
      ? await feedbackSinceLastPush(pool, step.taskId)
      : [
          ...(await changesAskedOfPlan(pool, step.taskId)),
          ...unread.map((review) => review.notes)
        ]),
    ...answers.map(askedDuringBuild)
  ];
};

const briefFor = async (step: Step, inputs: SessionInputs) => {
  const { context, config, role, taskId } = step;
  const { pool } = step.deps;
  return buildBrief({
    ...taskBriefFields(context, config),
    role,
    taskBranch: step.taskBranch,
    requestThread: role === 'spec' || role === 'interviewer' ? await requestThreadOf(step) : [],
    feedback: step.builds ? await buildNotesOf(step, inputs) : [],
    firstRound: !onTaskBranch(step, inputs),
    prTemplate: inputs.prTemplate?.path ?? null,
    changedPaths: listsChangedPaths(role, gateOf(step))
      ? await latestPushedPaths(pool, taskId)
      : [],
    chooser:
      role === 'chooser'
        ? chooserContextOf(context.task, config, gateOf(step), inputs.members)
        : undefined,
    questionsAsked: inputs.questionsAsked,
    standards: role === 'onboarder' ? config.docs.standards : undefined,
    sizeLimits:
      role === 'spec'
        ? { lanes: config.lanes, lane: context.task.lane, shape: inputs.specShape }
        : undefined,
    reviewHead: briefHeadOf(inputs.reviewHead)
  });
};

/** The checks on a result of a role that writes no files, from what its step gathered. */
export const readOnlyChecks = (
  role: RunnerRole,
  gate: Gate,
  inputs: Pick<StepInputs, 'members' | 'questionsAsked' | 'specShape'>
) => {
  if (role === 'chooser') {
    return planProblems(gate, new Set(inputs.members.map((member) => member.id)));
  }
  if (role === 'spec') return shapeProblems(inputs.specShape);
  return role === 'interviewer' ? interviewProblems(inputs.questionsAsked) : undefined;
};

/** The project's checks on a result, beyond its contract; their problems go back to the agent. */
const validatorFor = (step: Step, inputs: StepInputs) => {
  if (!step.builds) return readOnlyChecks(step.role, gateOf(step), inputs);
  return (output: AgentOutput<RunnerRole>) => [
    ...titleProblems(step.config.pullRequest.titlePattern)(output),
    ...bodyProblems(inputs.prTemplate)(output),
    // The onboarder's contract has no review answer, so only the builder is held to one.
    ...(step.role === 'builder' ? reviewProblems(inputs.githubReviews)(output) : [])
  ];
};

/** The run was failed outside its step before its session started; the session is interrupted. */
export class RunStoppedError extends Error {}

/**
 * Records the session on its run. A run failed before its session existed (a build taken over in
 * that window) is stopped here, before the brief is sent: nothing else knows the session to
 * interrupt it.
 */
const registerSession = async (step: Step, sessionId: string, live: LiveRun | undefined) => {
  live?.session(sessionId);
  if (await setRunExternalId(step.deps.pool, step.runId, sessionId)) return;
  await step.deps.agents.send(sessionId, [{ type: 'user.interrupt' }]).catch(() => {});
  throw new RunStoppedError('the run was stopped before its session started');
};

export const runSession = async (
  step: Step,
  inputs: SessionInputs,
  token: string,
  live: LiveRun | undefined
) => {
  const { context, config, role, runId, agent } = step;
  const { pool } = step.deps;
  const lane = context.task.lane ?? 'standard';
  return executeRun(step.deps.agents, {
    role,
    brief: await briefFor(step, inputs),
    session: {
      agentId: agent.externalAgentId,
      agentVersion: agent.version,
      model: await modelForStep(step),
      environmentId: step.environmentId,
      title: `Officina #${context.number} ${role}`,
      metadata: { task_id: step.taskId, run_id: runId, role },
      repository: {
        url: `https://github.com/${context.repo}`,
        token,
        branch: onTaskBranch(step, inputs) ? step.taskBranch : context.defaultBranch,
        ...(inputs.reviewHead && !inputs.reviewHead.differingHead
          ? { commit: inputs.reviewHead.sha }
          : {})
      },
      budgetCents: runBudgetCents(role, config.lanes[lane].budgetUsd)
    },
    validate: validatorFor(step, inputs),
    onSessionCreated: (sessionId) => registerSession(step, sessionId, live),
    // The log is for people to read; an event it cannot hold must not end the run, which still
    // has its refs to check and its result to apply.
    onEvent: (event) => appendRunEvent(pool, runId, event.type, event).catch(() => {})
  });
};
