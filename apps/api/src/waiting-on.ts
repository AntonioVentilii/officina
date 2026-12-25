import {
  GATE_ACTIONS,
  TERMINAL_STAGES,
  buildsTask,
  can,
  canAnswer,
  readsTask,
  type Blocked,
  type BuildWait,
  type Gate,
  type Stage
} from '@officina/core';
import type { BoardTaskRow } from '@officina/db';
import type { ApprovalState } from './approval-view';
import { buildWaitLabel } from './build-wait';
import { buildReasonFor } from './confidential';
import { askedOfLabel, describeRequirement, readable } from './labels';
import { learningPullRequestsFor } from './learnings-view';
import type { ProjectFacts } from './project-facts';
import { handoffWait } from './question-view';
import { viewerMember, type TaskViewer } from './viewer';

/** Who or what the task waits on right now, from the viewer's point of view. */
export interface WaitingOn {
  readonly kind: 'agent' | 'people' | 'github' | 'nobody';
  readonly label: string;
  /** The viewer can move the task on. */
  readonly me: boolean;
}

/** What was read about one task for its view: where its gate stands and what it waits for. */
export interface TaskFacts {
  readonly approval: ApprovalState | null;
  readonly wait: BuildWait | null;
}

/**
 * A finished task waits on nobody, unless a learning pull request it gave is still open: then it
 * waits on whoever merges in the project, as a result ready to merge does. Its stage stays as it is.
 */
const afterTheTask = (row: BoardTaskRow, viewer: TaskViewer): WaitingOn => {
  const open = learningPullRequestsFor(row, viewer).filter((pr) => pr.state === 'open');
  if (!open.length) return { kind: 'nobody', label: row.stage, me: false };
  const numbers = open.map((pr) => `#${pr.number}`).join(', ');
  return {
    kind: 'github',
    label: `Merge the learning pull request${open.length > 1 ? 's' : ''} ${numbers} on GitHub`,
    me: can(viewerMember(viewer), 'merge')
  };
};

/** What a task waits on while its build is being handed in: nobody, it is at work. */
const handingInWait = (row: BoardTaskRow, names: ReadonlyMap<string, string>): WaitingOn => ({
  kind: 'people',
  label: `${row.handingInBy ? (names.get(row.handingInBy) ?? 'A former member') : 'Someone'} is handing the build in`,
  me: false
});

/** Who a held task waits on: whoever may answer its question, or close it after an early merge. */
const questionWait = (
  row: BoardTaskRow,
  blocked: Blocked,
  viewer: TaskViewer,
  names: ReadonlyMap<string, string>
): WaitingOn => {
  const who = askedOfLabel(blocked.askedOf, names);
  const label = row.mergedEarly
    ? `Merged on GitHub before verification: ${who} decides`
    : blocked.handoff?.needs.length
      ? `Agents cannot go on: needs ${handoffWait(blocked, names)}`
      : `A question for ${who}`;
  return {
    kind: 'people',
    label,
    me: readsTask(viewer, row) && canAnswer(viewerMember(viewer), blocked.askedOf)
  };
};

/** What each stage's wait is read from: the task, who looks at it, and what was read about it. */
interface StageInput {
  readonly row: BoardTaskRow;
  readonly viewer: TaskViewer;
  readonly task: TaskFacts;
  readonly facts: Pick<ProjectFacts, 'config' | 'onboarding' | 'names'>;
}

const agentWait = (label: string): WaitingOn => ({ kind: 'agent', label, me: false });

/** An agent step: under way while one of the task's roles runs, else the next thing to happen. */
const agentStep =
  (now: string, next: string) =>
  ({ row }: StageInput): WaitingOn =>
    agentWait(row.runningRoles.length ? now : next);

const triageWait = ({ viewer }: StageInput): WaitingOn => ({
  kind: 'people',
  label: 'A maintainer accepts or declines it',
  me: can(viewerMember(viewer), 'triage')
});

/** What people decide at the gate, in words. */
const gateNoun = (row: BoardTaskRow, gate: Gate): string => {
  if (gate === 'verifying') return 'A check of the result';
  return row.splitProposed ? 'Approval of the proposed split' : 'Plan approval';
};

/**
 * Whether the viewer was asked by the chooser's plan to check at this gate, may, and has not yet. One
 * who may not read a confidential task cannot check it, whatever the plan says.
 */
const askedAtGate = ({ row, viewer, task }: StageInput, gate: Gate): boolean =>
  Boolean(
    row.approvalPlans[gate]?.verifiers.some((verifier) => verifier.memberId === viewer.memberId)
  ) &&
  !task.approval?.approverIds.includes(viewer.memberId) &&
  readsTask(viewer, row) &&
  can(viewerMember(viewer), GATE_ACTIONS[gate]);

const gateWait =
  (gate: Gate) =>
  (input: StageInput): WaitingOn => {
    const { approval } = input.task;
    if (approval && !approval.planned) return agentWait('Deciding who approves');
    const pending = approval?.pending ?? [];
    const noun = gateNoun(input.row, gate);
    return {
      kind: 'people',
      label: pending.length
        ? `${noun} by ${[...new Set(readable(pending).map(describeRequirement))].join(' and ')}`
        : noun,
      me:
        Boolean(approval?.canApprove.includes(input.viewer.memberId)) ||
        (pending.length > 0 && askedAtGate(input, gate))
    };
  };

const readyStageWait = ({ row, viewer, task, facts }: StageInput): WaitingOn => {
  if (task.wait) return agentWait(buildWaitLabel(task.wait));
  const byPerson = buildReasonFor(facts.config, row, viewer);
  if (byPerson)
    return {
      kind: 'people',
      label: `Needs a developer: a developer claims the build. ${byPerson}`,
      me: buildsTask(viewer, row)
    };
  return agentWait(
    row.kind === 'request' && facts.onboarding !== null
      ? `Builds once the agent docs of task ${facts.onboarding} are merged`
      : 'Waiting for a build slot'
  );
};

const agentBuilds = agentStep('An agent is building it', 'An agent builds it next');

const buildingWait = (input: StageInput): WaitingOn => {
  const { row, viewer, facts } = input;
  if (row.assignee?.kind !== 'member') return agentBuilds(input);
  return {
    kind: 'people',
    label: `${facts.names.get(row.assignee.memberId) ?? 'A person'} is building it, then hands it in`,
    me: row.assignee.memberId === viewer.memberId
  };
};

const mergingWait = ({ row, viewer }: StageInput): WaitingOn => {
  if (row.mergeHeld)
    return {
      kind: 'github',
      label: 'Do not merge yet: the branch holds commits nobody verified',
      me: false
    };
  return row.autoMergeOn
    ? { kind: 'github', label: 'Merging once GitHub checks pass', me: false }
    : { kind: 'github', label: 'Merge on GitHub', me: can(viewerMember(viewer), 'merge') };
};

/** What a task that nothing holds waits on at each stage; a finished one is `afterTheTask`'s. */
const STAGE_WAITS: Partial<Record<Stage, (input: StageInput) => WaitingOn>> = {
  request: agentStep('An agent is reading the request', 'An agent reads it next'),
  triage: triageWait,
  speccing: agentStep('An agent is writing the plan', 'An agent writes the plan next'),
  spec_review: gateWait('spec_review'),
  ready: readyStageWait,
  building: buildingWait,
  reviewing: agentStep('Agents are reviewing it', 'Agents review it next'),
  choosing: () => agentWait('Preparing what to check'),
  verifying: gateWait('verifying'),
  merging: mergingWait
};

export const waitingOn = (
  row: BoardTaskRow,
  viewer: TaskViewer,
  task: TaskFacts,
  facts: Pick<ProjectFacts, 'config' | 'onboarding' | 'names'>
): WaitingOn => {
  if (TERMINAL_STAGES.has(row.stage)) return afterTheTask(row, viewer);
  if (row.paused)
    return { kind: 'people', label: 'Paused', me: can(viewerMember(viewer), 'steer') };
  if (row.blocked) return questionWait(row, row.blocked, viewer, facts.names);
  // A hand-in under way waits on nobody, from its first GitHub read to the pull request it opens
  // once the task has moved on to review: it is at work, on every board.
  if (row.handingInSince) return handingInWait(row, facts.names);
  return (
    STAGE_WAITS[row.stage]?.({ row, viewer, task, facts }) ?? {
      kind: 'nobody',
      label: row.stage,
      me: false
    }
  );
};
