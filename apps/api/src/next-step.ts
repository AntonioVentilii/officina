import {
  buildsTask,
  canAnswer,
  canRequestChanges,
  canSubmitRequest,
  isGate,
  isOnHold,
  type Blocked,
  type Member,
  type Stage,
  type Task
} from '@officina/core';
import type { StoredTaskContext } from '@officina/db';
import type { ApprovalState } from './approval-view';
import type { ProjectFacts } from './project-facts';
import { SENT_BACK } from './review-findings';
import type { WaitingOn } from './waiting-on';

/**
 * The next step of a stage whose turn never changes hands, a gate's once its approval is planned;
 * `TURN_STEP` has the others.
 */
const NEXT_STEP: Partial<Record<string, string>> = {
  request: 'the interviewer is reading the request',
  triage: 'task accept --number {n}   (or: task decline --number {n} --reason "...")',
  speccing: 'an agent is writing the spec; check back with task show',
  spec_review: 'read the spec, then: task approve --number {n}',
  split_review: 'read the proposed split, then: task approve --number {n} to open its sub-tasks',
  reviewing: 'agents are reviewing it, the spec first and then the code; check back with task show',
  choosing: 'an agent is preparing the verification checklist',
  verifying: 'check the pull request, then: task approve --number {n}',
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

/** `TURN_STEP`, but for whoever holds a build they may no longer build: they can only give it back. */
const turnStep = (task: Pick<Task, 'stage' | 'guards'>, viewer: Member): string | undefined =>
  task.stage === 'building' && !buildsTask(viewer, task)
    ? 'task hand-back --number {n}'
    : TURN_STEP[task.stage];

/** The other way out of a gate, for whoever may send the work back and not only approve. */
const CHANGES = 'or: task changes --number {n} --note "..."';
const KEEP_WHOLE = 'to keep it as one task, use the board or Claude';

/** The next step at a gate until the approval chooser has planned it: nobody can approve yet. */
const PLANNING_STEP = 'the approval chooser is deciding who approves; check back with task show';

/** How to answer the open question: in words, or by an option at the version it was read at. */
const answerHint = (blocked: Blocked, version: number): string =>
  blocked.options?.length
    ? `task answer --number {n} --option <letter> --version ${version}   (or: task answer --number {n} --text "...")`
    : 'task answer --number {n} --text "..."';

/** What a task whose pull request merged early waits for, which no CLI command does. */
const CLOSE_MERGED_HINT = 'close the task as done with a reason on the board, or cancel it';

/** What the last line of `task show` is read from, for the member who asked. */
interface StepInput extends Pick<ProjectFacts, 'config' | 'members'> {
  readonly context: Pick<StoredTaskContext, 'task' | 'version'>;
  readonly viewer: Member;
  /** Whether the member may read the task's words. */
  readonly reads: boolean;
  readonly approval: ApprovalState | null;
  readonly waiting: WaitingOn;
  /** Whether the reviewers sent the build back. */
  readonly sentBack: boolean;
}

/** What the viewer does at a gate: approve, and send the work back when the policy lets them. */
const gateStep = ({ context: { task }, viewer, config, members }: StepInput): string => {
  const split = task.splitProposed && task.stage === 'spec_review';
  const step = NEXT_STEP[split ? 'split_review' : task.stage] ?? '';
  if (!config || !canRequestChanges(task, { config, members }, viewer)) return step;
  return `${step}   (${split ? `${CHANGES}; ${KEEP_WHOLE}` : CHANGES})`;
};

/** The next step the stage itself gives, once the chooser has planned who approves at a gate. */
const stageStep = (input: StepInput): string => {
  const { approval, waiting, viewer } = input;
  const { task } = input.context;
  if (approval && !approval.planned) return PLANNING_STEP;
  if (waiting.kind === 'people' && !waiting.me) return waiting.label;
  if (isGate(task.stage)) return gateStep(input);
  const step = NEXT_STEP[task.stage] ?? '';
  return canSubmitRequest(task, viewer) ? `${step}; to skip it: task submit --number {n}` : step;
};

/** How the viewer can move a held task on, when they are among those who may. */
const heldStep = ({ context: { task, version }, viewer, reads }: StepInput): string | null => {
  if (!task.blocked || !reads || !canAnswer(viewer, task.blocked.askedOf)) return null;
  return task.mergedEarly ? CLOSE_MERGED_HINT : answerHint(task.blocked, version);
};

/** What moves the task on, with `{n}` where its number goes; only commands the viewer may run. */
export const nextStep = (input: StepInput): string => {
  const { waiting } = input;
  const { task } = input.context;
  const held = heldStep(input);
  // A paused task can still have its question answered.
  if (isOnHold(task)) return ['the task is paused', held].filter(Boolean).join('; ');
  if (task.blocked) return held ?? waiting.label;
  const turn = turnStep(task, input.viewer);
  // A done task may still wait for the pull request of a learning it gave.
  if (!turn) return waiting.kind === 'github' ? waiting.label : stageStep(input);
  const next = waiting.me ? `${waiting.label}   (${turn})` : waiting.label;
  return input.sentBack ? `${next}; ${SENT_BACK}` : next;
};
