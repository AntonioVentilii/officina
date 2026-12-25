import {
  GATE_ACTIONS,
  TERMINAL_STAGES,
  buildsTask,
  can,
  canAnswer,
  canRequestChanges,
  canSubmitRequest,
  gatePlanned,
  isGate,
  readsTask,
  type Blocked,
  type BuildWait,
  type Member
} from '@officina/core';
import type { BoardTaskRow } from '@officina/db';
import type { ProjectFacts } from './project-facts';
import { viewerMember, type BoardViewer } from './viewer';
import { mayTake } from './question-view';

type BoardAction =
  | 'submit'
  | 'accept'
  | 'decline'
  | 'claim'
  | 'hand_in'
  | 'hand_back'
  | 'approve'
  | 'changes'
  | 'keep_whole'
  | 'answer'
  | 'close_merged'
  | 'cancel'
  | 'force_model'
  | 'hand_question'
  | 'comment';

/**
 * A developer claims a build when it waits or the agent has it, and hands in what they pushed once
 * it is theirs: built by hand or with their own agents, it goes to the same review. They may hand
 * it back instead, and so may whoever may steer the work, for another person's build.
 */
const buildActions = (
  row: BoardTaskRow,
  viewer: BoardViewer,
  wait: BuildWait | null
): BoardAction[] => {
  if (row.stage === 'building' && row.assignee?.kind === 'member')
    return heldBuildActions(row, row.assignee.memberId, viewer);
  if (!buildsTask(viewer, row)) return [];
  // A task that waits for other tasks is claimed once it waits for nothing, as it is dispatched.
  if (row.stage === 'ready') return wait ? [] : ['claim'];
  return row.stage === 'building' && row.assignee ? ['claim'] : [];
};

/**
 * What may be done with a build a member holds: theirs, or another's for whoever may steer. Whoever
 * holds it may always hand it back, also once they may no longer build the task.
 */
const heldBuildActions = (
  row: BoardTaskRow,
  holderId: string,
  viewer: BoardViewer
): BoardAction[] => {
  if (holderId === viewer.memberId)
    return buildsTask(viewer, row) ? ['hand_in', 'hand_back'] : ['hand_back'];
  return can(viewer, 'steer') ? ['hand_back'] : [];
};

/**
 * Approving and sending back the work at the gate the task is at, once the approval chooser has
 * planned it. Sending it back is for whoever the gate's policy names, as the lifecycle decides.
 */
const gateActions = (
  row: BoardTaskRow,
  viewer: BoardViewer,
  facts: Pick<ProjectFacts, 'config' | 'members'>
): BoardAction[] => {
  if (!isGate(row.stage) || !gatePlanned(row, row.stage)) return [];
  const member = viewerMember(viewer);
  const approves = can(member, GATE_ACTIONS[row.stage]);
  // Nobody writes on a task they may not read, so they cannot send it back either.
  const sendsBack =
    readsTask(viewer, row) &&
    facts.config !== null &&
    canRequestChanges(row, { config: facts.config, members: facts.members }, member);
  return [
    ...(approves ? (['approve'] as const) : []),
    ...(sendsBack ? (['changes'] as const) : []),
    ...(sendsBack && row.splitProposed ? (['keep_whole'] as const) : [])
  ];
};

/**
 * What a member may do with a task's waiting question. An early merge's hold is not answered: it is
 * closed as done, or the task cancelled, and it is never handed on.
 */
const questionActions = (
  row: BoardTaskRow,
  blocked: Blocked,
  member: Member,
  { writes, members }: { readonly writes: boolean; readonly members: readonly Member[] }
): BoardAction[] => {
  if (row.mergedEarly) return writes && canAnswer(member, blocked.askedOf) ? ['close_merged'] : [];
  return [
    ...(writes && canAnswer(member, blocked.askedOf) ? (['answer'] as const) : []),
    ...(can(member, 'hand_question') && members.some((other) => mayTake(row, blocked, other))
      ? (['hand_question'] as const)
      : [])
  ];
};

/** What the task's question, or its stage when nothing holds it, lets the viewer do. */
const stageActions = (
  row: BoardTaskRow,
  viewer: BoardViewer,
  facts: Pick<ProjectFacts, 'config' | 'members'>,
  wait: BuildWait | null
): BoardAction[] => {
  const member = viewerMember(viewer);
  // A paused task's question stays answerable: the lifecycle accepts an answer while paused, and
  // waitingOn alone says the task waits on whoever may resume it.
  if (row.blocked)
    return questionActions(row, row.blocked, member, {
      writes: readsTask(viewer, row),
      members: facts.members
    });
  if (row.paused) return [];
  return [
    ...(row.stage === 'triage' && can(member, 'triage') ? (['accept', 'decline'] as const) : []),
    ...buildActions(row, viewer, wait),
    ...gateActions(row, viewer, facts)
  ];
};

export const actionsFor = (
  row: BoardTaskRow,
  viewer: BoardViewer,
  facts: Pick<ProjectFacts, 'config' | 'members'>,
  wait: BuildWait | null
): BoardAction[] => {
  const member = viewerMember(viewer);
  // Nobody writes on a task they may not read: no comment or answer.
  const comments: BoardAction[] =
    readsTask(viewer, row) && can(member, 'comment') ? ['comment'] : [];
  // A finished task, or one whose build is being handed in, takes nothing but comments.
  if (TERMINAL_STAGES.has(row.stage) || row.handingInSince) return comments;
  const steers = can(member, 'steer');
  const withdraws = row.requesterId === viewer.memberId && can(member, 'request');
  return [
    ...(canSubmitRequest(row, member) ? (['submit'] as const) : []),
    ...stageActions(row, viewer, facts, wait),
    ...(steers || withdraws ? (['cancel'] as const) : []),
    ...(steers ? (['force_model'] as const) : []),
    ...comments
  ];
};
