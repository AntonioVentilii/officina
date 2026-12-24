import type { ProjectConfig } from '../config';
import { can, type Action } from '../permissions';
import type { Approval } from '../policies';
import type { Member } from '../roles';
import type { BuildWait } from '../subtasks';
import type { Actor } from './actors';
import type { Command } from './commands';
import type { DomainEvent } from './events';
import type { ApprovalProposal } from './proposals';
import type { Stage } from './stages';
import type { Task } from './task';

export type DecisionError =
  | 'terminal'
  | 'wrong_stage'
  | 'not_allowed'
  | 'agents_cannot_approve'
  | 'blocked'
  | 'paused'
  | 'already_blocked'
  | 'not_blocked'
  | 'already_paused'
  | 'not_paused'
  | 'no_lane'
  | 'no_head'
  | 'wip_limit'
  | 'agents_cannot_build_lane'
  | 'needs_developer'
  | 'not_planned'
  | 'stale_head'
  | 'awaiting_onboarding'
  | 'awaiting_tasks'
  | 'split_proposed'
  | 'confirm_on_board'
  | 'no_proposal'
  | 'merged_early'
  /** The member a question is handed to may not answer it, or may not read the task. */
  | 'not_answerer';

export type Decision =
  | { readonly ok: true; readonly task: Task; readonly events: readonly DomainEvent[] }
  | { readonly ok: false; readonly error: DecisionError };

export interface DecideContext {
  readonly config: ProjectConfig;
  readonly members: readonly Member[];
  /** Every approval already recorded on this task, for any subject. */
  readonly approvals: readonly Approval[];
  /**
   * The project has an onboarding task that is not done yet. The store reads it under the project
   * lock that opening one takes, so a dispatch and a new gate can never cross.
   */
  readonly onboardingOpen: boolean;
  /**
   * The approvals connected apps proposed that still wait for their member (`openProposals`). Only
   * proposing and discarding read them, so the store loads them for those commands alone.
   */
  readonly proposals?: readonly ApprovalProposal[];
  /**
   * What the task waits for before it may be built (`buildWait`): the tasks it waits for, its own
   * open sub-tasks, or a sibling in flight that changes the same files. Only a dispatch or a claim
   * of a `ready` task reads it, so the store loads it for those alone.
   */
  readonly buildWait?: BuildWait | null;
}

/** How one command is decided, once `decide` has let it through on a held or closed task. */
export type Handler<T extends Command['type']> = (
  task: Task,
  command: Extract<Command, { type: T }>,
  actor: Actor,
  context: DecideContext
) => Decision;

export const fail = (error: DecisionError): Decision => ({ ok: false, error });

export const ok = (task: Task, events: DomainEvent[]): Decision => ({ ok: true, task, events });

export const moveTo = (task: Task, to: Stage, changes: Partial<Task> = {}): [Task, DomainEvent] => [
  { ...task, ...changes, stage: to },
  { type: 'stage_changed', from: task.stage, to }
];

export const memberFor = (actor: Actor, context: DecideContext): Member | undefined =>
  actor.kind === 'member'
    ? context.members.find((member) => member.id === actor.memberId)
    : undefined;

/** Whether the actor is a member the permission matrix lets take the action. */
export const memberCan = (actor: Actor, context: DecideContext, action: Action): boolean => {
  const member = memberFor(actor, context);
  return member !== undefined && can(member, action);
};
