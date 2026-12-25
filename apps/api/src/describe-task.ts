import {
  currentPlan,
  can,
  canAnswer,
  canSubmitRequest,
  isOnHold,
  mergedEarlyText,
  parseProjectConfig,
  readsTask,
  type ApprovalPlan,
  type Blocked,
  type Member,
  type Stage
} from '@officina/core';
import {
  latestChooserResult,
  listProjectMemberProfiles,
  listProjectMembers,
  listRuns,
  listTaskEvents,
  listTaskSummaries,
  loadBoardTask,
  loadProjectMember,
  loadTaskContext,
  openOnboardingTask,
  type BoardTaskRow
} from '@officina/db';
import type { Pool } from 'pg';
import { allowanceText, allowanceView } from './allowance';
import { approvalState, approvalView, type ApprovalState } from './approval-view';
import { readyWait } from './build-wait';
import { checklistLines, checklistView, type ChosenChecklist } from './checklist-view';
import { CONFIDENTIAL } from './confidential';
import { modelLine } from './forced-model';
import { askedOfLabel, describeRequirement } from './labels';
import { optionText, optionsFor, questionFor } from './question-view';
import { SENT_BACK, reviewFindingsFor, reviewLines } from './review-findings';
import { consoleUrl } from './runs-view';
import { TaskCommandError } from './task-errors';
import { resolveTarget, type Target } from './task-target';
import { waitingOn, type WaitingOn } from './waiting-on';

/** What an agent wrote, set off from Officina's own words in the terminal. */
const indent = (text: string) =>
  text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');

const money = (cents: number | null) =>
  cents === null ? 'cost unknown' : `$${(cents / 100).toFixed(2)}`;

/**
 * The next step of a stage whose turn never changes hands, a gate's once its approval is planned;
 * `TURN_STEP` has the others.
 */
const NEXT_STEP: Partial<Record<string, string>> = {
  request: 'the interviewer is reading the request',
  triage: 'task accept --number {n}   (or: task decline --number {n} --reason "...")',
  speccing: 'an agent is writing the spec; check back with task show',
  spec_review:
    'read the spec, then: task approve --number {n}   (or: task changes --number {n} --note "...")',
  split_review:
    'read the proposed split, then: task approve --number {n} to open its sub-tasks   (or: task changes --number {n} --note "..."; to keep it as one task, use the board or Claude)',
  reviewing: 'agents are reviewing it, the spec first and then the code; check back with task show',
  choosing: 'an agent is preparing the verification checklist',
  verifying:
    'check the pull request, then: task approve --number {n}   (or: task changes --number {n} --note "...")',
  done: 'nothing: the task is done',
  declined: 'nothing: the task was declined',
  cancelled: 'nothing: the task was cancelled'
};

/**
 * At these stages an agent, a person or GitHub may be next, so `waitingOn` says who, as on the
 * board; here is what the member whose turn it is does.
 */
const TURN_STEP: Partial<Record<Stage, string>> = {
  ready: 'task claim --number {n}',
  building:
    'push it, then: task hand-in --number {n} --title "<pull request title>" [--body "<pull request body>"]',
  merging: 'approve and merge the pull request there; the task closes itself'
};

/** The next step at a gate until the approval chooser has planned it: nobody can approve yet. */
const PLANNING_STEP = 'the approval chooser is deciding who approves; check back with task show';

/** The approval plan of the task's gate and who must still approve, for `describeTask`. */
const approvalLines = (
  approval: ApprovalState,
  plan: ApprovalPlan | undefined,
  names: ReadonlyMap<string, string>,
  /** The task's words as this viewer may read them (a confidential task hides them). */
  shown: (text: string) => string
): string[] => {
  if (!approval.planned) return ['', 'Waiting for the approval chooser to decide who approves.'];
  const needed = [
    `Approval needed from: ${approvalView(approval).pending.join(', ') || 'nobody (satisfied)'}`,
    ...(approval.waived.length
      ? [
          `Waived (nobody holds the role yet): ${approval.waived.map(describeRequirement).join(', ')}`
        ]
      : [])
  ];
  // A proposed split has no approval plan: the lane's policy says who decides on it.
  if (!plan) return ['', 'A proposed split: approving it opens its sub-tasks.', ...needed];
  return [
    '',
    `Approval plan: check depth ${plan.depth}. ${shown(plan.rationale)}`,
    ...plan.extra.map(
      (item) => `  also needs ${describeRequirement(item.requirement)}: ${shown(item.reason)}`
    ),
    ...plan.verifiers.map(
      (verifier) =>
        `  asks ${names.get(verifier.memberId) ?? 'a former member'} to verify: ${shown(verifier.reason)}`
    ),
    '',
    ...needed
  ];
};

/** The open question for `describeTask`: who it is for, its words, then each option by letter. */
const blockedLines = (
  blocked: Blocked,
  viewer: Member,
  names: ReadonlyMap<string, string>,
  reads: boolean
): string[] => [
  '',
  `BLOCKED, question for ${askedOfLabel(blocked.askedOf, names)}:`,
  `  ${reads ? questionFor(viewer, blocked) : CONFIDENTIAL}`,
  ...(reads ? optionsFor(viewer, blocked) : []).map((option) => `  ${optionText(option)}`)
];

/** How to answer the open question: in words, or by an option at the version it was read at. */
const answerHint = (blocked: Blocked, version: number): string =>
  blocked.options?.length
    ? `task answer --number {n} --option <letter> --version ${version}   (or: task answer --number {n} --text "...")`
    : 'task answer --number {n} --text "..."';

/** What a task whose pull request merged early waits for, which no CLI command does. */
const CLOSE_MERGED_HINT = 'close the task as done with a reason on the board, or cancel it';

type TaskContext = NonNullable<Awaited<ReturnType<typeof loadTaskContext>>>;

/** One task as `describeTask` prints it for the member who asked. */
interface Described {
  readonly taskId: string;
  readonly projectId: string;
  readonly context: TaskContext;
  readonly viewer: Member;
  readonly names: ReadonlyMap<string, string>;
  /** Whether the member may read the task's words; `shown` hides them when not. */
  readonly reads: boolean;
  readonly shown: (text: string) => string;
}

const headerLines = ({ number, title, task }: TaskContext): string[] => [
  `Task #${number}: ${title}`,
  `Stage: ${task.stage}   Lane: ${task.lane ?? 'not set yet'}   User-visible: ${task.userVisible ? 'yes' : 'no'}${isOnHold(task) ? '   PAUSED' : ''}`
];

/** What holds the task: an early merge on GitHub, or an open question. */
const holdLines = ({ context: { task }, viewer, names, reads, shown }: Described): string[] => [
  ...(task.mergedEarly ? ['', shown(mergedEarlyText(task.mergedEarly))] : []),
  ...(task.blocked ? blockedLines(task.blocked, viewer, names, reads) : [])
];

const allowanceLines = async (
  pool: Pool,
  { taskId, context, names }: Described
): Promise<string[]> => {
  const allowance = allowanceView(context.task, await listTaskEvents(pool, taskId), names);
  return allowance ? ['', allowanceText(allowance)] : [];
};

/** Where the task's gate stands, `null` when it is not at one. */
const gateState = async (pool: Pool, { projectId, context, names }: Described) =>
  approvalState(pool, context.task, {
    members: await listProjectMembers(pool, projectId),
    names,
    rawConfig: context.rawConfig
  });

const gateLines = (
  approval: ApprovalState | null,
  { context, names, shown }: Described
): string[] =>
  approval ? approvalLines(approval, currentPlan(context.task, approval.gate), names, shown) : [];

const pullRequestLines = ({ context, reads }: Described): string[] =>
  context.pullRequest && reads
    ? ['', `Pull request: https://github.com/${context.repo}/pull/${context.pullRequest}`]
    : [];

const checklistSection = async (
  pool: Pool,
  { taskId, context, viewer, reads }: Described
): Promise<string[]> => {
  const checklist = await checklistView(pool, {
    taskId,
    task: context.task,
    viewer,
    chosen: (await latestChooserResult(pool, taskId)) as ChosenChecklist | null
  });
  if (!checklist?.checklist.length) return [];
  return ['', ...(reads ? checklistLines(checklist, 'Checklist:') : ['Checklist:', CONFIDENTIAL])];
};

const specLines = ({ context, shown }: Described): string[] =>
  context.latestSpec
    ? ['', `Spec, version ${context.task.specVersion}:`, '', shown(context.latestSpec)]
    : [];

/** Runs quote the code and carry costs: like the board, only for members with `see_runs`. */
const runLines = async (
  pool: Pool,
  { taskId, context, viewer }: Described,
  consoleWorkspace: string | undefined
): Promise<string[]> => {
  if (!can(viewer, 'see_runs')) return [];
  const model = ['', modelLine(context.task.forcedModel)];
  const runs = await listRuns(pool, taskId);
  if (!runs.length) return model;
  return [
    ...model,
    '',
    'Agent runs:',
    ...runs.map((run) => {
      const url = consoleUrl(consoleWorkspace, run.sessionId);
      const link = url ? `   ${url}` : '';
      return `  ${run.role.padEnd(21)} ${run.status.padEnd(10)} ${money(run.costCents)}${link}`;
    })
  ];
};

/** Whose turn it is, as the board says it to the same member. */
const turnOf = async (
  pool: Pool,
  row: BoardTaskRow,
  { projectId, context, viewer, names }: Described,
  approval: ApprovalState | null
) => {
  const config = parseProjectConfig(context.rawConfig);
  return waitingOn(
    row,
    { memberId: viewer.id, role: viewer.role, domains: viewer.domains },
    { approval, wait: await readyWait(pool, row) },
    {
      config: config.ok ? config.config : null,
      onboarding: (await openOnboardingTask(pool, projectId))?.number ?? null,
      names
    }
  );
};

/** The next step the stage itself gives, once the chooser has planned who approves at a gate. */
const stageStep = (
  { context: { task }, viewer }: Described,
  approval: ApprovalState | null,
  waiting: WaitingOn
): string => {
  if (approval && !approval.planned) return PLANNING_STEP;
  if (waiting.kind === 'people' && !waiting.me) return waiting.label;
  const { stage, splitProposed } = task;
  const step = NEXT_STEP[splitProposed && stage === 'spec_review' ? 'split_review' : stage] ?? '';
  return canSubmitRequest(task, viewer) ? `${step}; to skip it: task submit --number {n}` : step;
};

/** How the viewer can move a held task on, when they are among those who may. */
const heldStep = ({ context: { task, version }, viewer, reads }: Described): string | null => {
  if (!task.blocked || !reads || !canAnswer(viewer, task.blocked.askedOf)) return null;
  return task.mergedEarly ? CLOSE_MERGED_HINT : answerHint(task.blocked, version);
};

/** What moves the task on, with `{n}` where its number goes; only commands the viewer may run. */
const nextStep = (
  described: Described,
  sentBack: boolean,
  approval: ApprovalState | null,
  waiting: WaitingOn
): string => {
  const { task } = described.context;
  const held = heldStep(described);
  // A paused task can still have its question answered.
  if (isOnHold(task)) return ['the task is paused', held].filter(Boolean).join('; ');
  if (task.blocked) return held ?? waiting.label;
  const turn = TURN_STEP[task.stage];
  // A done task may still wait for the pull request of a learning it gave.
  if (!turn)
    return waiting.kind === 'github' ? waiting.label : stageStep(described, approval, waiting);
  const next = waiting.me ? `${waiting.label}   (${turn})` : waiting.label;
  return sentBack ? `${next}; ${SENT_BACK}` : next;
};

/** A human-readable status of one task: where it is, what it waits for, and what to do next. */
export const describeTask = async (
  pool: Pool,
  input: Target & { readonly number: number; readonly consoleWorkspace?: string | undefined }
): Promise<string> => {
  const { projectId, memberId } = await resolveTarget(pool, input);
  const row = await loadBoardTask(pool, projectId, input.number);
  if (!row) throw new TaskCommandError(`task #${input.number} not found`);
  const taskId = row.id;
  const context = (await loadTaskContext(pool, taskId))!;
  const viewer = await loadProjectMember(pool, projectId, memberId);
  if (!viewer) throw new TaskCommandError('you are not a member of this project');
  const { task } = context;
  // As on the board: a confidential task's words only for members who may see them.
  const reads = readsTask(viewer, task);
  const described: Described = {
    taskId,
    projectId,
    context,
    viewer,
    names: new Map(
      (await listProjectMemberProfiles(pool, projectId)).map((member) => [member.id, member.name])
    ),
    reads,
    shown: (text) => (reads ? text : CONFIDENTIAL)
  };
  const approval = await gateState(pool, described);
  const lines = [
    ...headerLines(context),
    ...holdLines(described),
    ...(await allowanceLines(pool, described)),
    ...gateLines(approval, described),
    ...pullRequestLines(described),
    ...(await checklistSection(pool, described)),
    ...specLines(described),
    ...(await runLines(pool, described, input.consoleWorkspace))
  ];
  const reviews = await reviewFindingsFor(pool, viewer, { ...task, id: taskId });
  if (reviews?.latest) lines.push('', ...reviewLines(reviews, indent));
  const next = nextStep(
    described,
    reviews?.sentBack ?? false,
    approval,
    await turnOf(pool, row, described, approval)
  );
  lines.push('', `Next: ${next.replaceAll('{n}', String(context.number))}`);
  return lines.join('\n');
};

export const listTasksText = async (pool: Pool, target: Target): Promise<string> => {
  const { projectId } = await resolveTarget(pool, target);
  const tasks = await listTaskSummaries(pool, projectId);
  if (!tasks.length)
    return 'No tasks yet. Start one with: task create --title "..." --request "..."';
  return tasks
    .map(
      (task) =>
        `#${String(task.number).padEnd(4)} ${task.stage.padEnd(12)} ${(task.lane ?? '-').padEnd(9)} ${isOnHold(task) ? 'PAUSED ' : ''}${task.blocked ? 'BLOCKED ' : ''}${task.title}`
    )
    .join('\n');
};
