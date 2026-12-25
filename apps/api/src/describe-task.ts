import {
  can,
  isOnHold,
  mergedEarlyText,
  parseProjectConfig,
  readsTask,
  type ApprovalPlan,
  type Blocked,
  type Member,
  type ProjectConfig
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
import { nextStep } from './next-step';
import type { ProjectFacts } from './project-facts';
import { optionText, optionsFor, questionFor } from './question-view';
import { reviewFindingsFor, reviewLines } from './review-findings';
import { consoleUrl } from './runs-view';
import { TaskCommandError } from './task-errors';
import { resolveTarget, type Target } from './task-target';
import { waitingOn } from './waiting-on';

/** What an agent wrote, set off from Officina's own words in the terminal. */
const indent = (text: string) =>
  text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');

const money = (cents: number | null) =>
  cents === null ? 'cost unknown' : `$${(cents / 100).toFixed(2)}`;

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

type TaskContext = NonNullable<Awaited<ReturnType<typeof loadTaskContext>>>;

/** One task as `describeTask` prints it for the member who asked. */
interface Described {
  readonly taskId: string;
  readonly projectId: string;
  readonly context: TaskContext;
  /** The project's config, `null` when the one it stores cannot be read. */
  readonly config: ProjectConfig | null;
  readonly members: ProjectFacts['members'];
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
const gateState = (pool: Pool, { context, members, names }: Described) =>
  approvalState(pool, context.task, {
    members,
    names,
    rawConfig: context.rawConfig
  });

const gateLines = (
  approval: ApprovalState | null,
  { context, names, shown }: Described
): string[] =>
  approval ? approvalLines(approval, context.task.approvalPlans[approval.gate], names, shown) : [];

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
  { projectId, config, viewer, names }: Described,
  approval: ApprovalState | null
) =>
  waitingOn(
    row,
    { memberId: viewer.id, role: viewer.role, domains: viewer.domains },
    { approval, wait: await readyWait(pool, row) },
    { config, onboarding: (await openOnboardingTask(pool, projectId))?.number ?? null, names }
  );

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
  const config = parseProjectConfig(context.rawConfig);
  const described: Described = {
    taskId,
    projectId,
    context,
    config: config.ok ? config.config : null,
    members: await listProjectMembers(pool, projectId),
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
  const next = nextStep({
    ...described,
    approval,
    waiting: await turnOf(pool, row, described, approval),
    sentBack: reviews?.sentBack ?? false
  });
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
