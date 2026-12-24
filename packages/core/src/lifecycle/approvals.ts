import { isGate, type Gate } from '../config';
import { GATE_ACTIONS, can } from '../permissions';
import { evaluatePolicy, policyContext, type Approval } from '../policies';
import type { Member } from '../roles';
import type { Actor } from './actors';
import {
  fail,
  memberFor,
  moveTo,
  ok,
  type DecideContext,
  type DecisionError,
  type Handler
} from './decision';
import type { DomainEvent } from './events';
import { backToBuilding } from './fix-rounds';
import { canRequestChanges, effectivePolicy, gatePlanned, gateSubject } from './gates';
import { withWordsOf } from './owner-hold';
import { sameProposal } from './proposals';
import type { Task } from './task';

/**
 * Whether `actor` may approve the task's gate now, and what they would approve: the gate, its
 * subject and who they are. Approving and proposing an approval ask the same.
 */
const approvalFor = (
  task: Task,
  actor: Actor,
  context: DecideContext
):
  | { readonly ok: true; readonly gate: Gate; readonly subject: string; readonly member: Member }
  | { readonly ok: false; readonly error: DecisionError } => {
  if (!isGate(task.stage)) return { ok: false, error: 'wrong_stage' };
  if (actor.kind !== 'member') return { ok: false, error: 'agents_cannot_approve' };
  const member = memberFor(actor, context);
  const gate: Gate = task.stage;
  if (member === undefined || !can(member, GATE_ACTIONS[gate]))
    return { ok: false, error: 'not_allowed' };
  if (task.lane === null) return { ok: false, error: 'no_lane' };
  const subject = gateSubject(task, gate);
  if (subject === null) return { ok: false, error: 'no_head' };
  // Nobody can approve before the approval chooser has said who needs to.
  if (!gatePlanned(task, gate)) return { ok: false, error: 'not_planned' };
  return { ok: true, gate, subject, member };
};

/** Whether a member's approval of this subject is already recorded. */
const hasApproved = (context: DecideContext, { memberId, subject }: Approval): boolean =>
  context.approvals.some(
    (approval) => approval.memberId === memberId && approval.subject === subject
  );

export const approve: Handler<'approve'> = (task, _command, actor, context) => {
  // An app acting for a member only proposes; the member confirms on the board.
  if (actor.kind === 'member' && actor.via) return fail('confirm_on_board');
  const allowed = approvalFor(task, actor, context);
  if (!allowed.ok) return fail(allowed.error);
  const { gate, subject, member } = allowed;
  const approval: Approval = { memberId: member.id, subject };
  const result = evaluatePolicy(
    effectivePolicy(context.config, task, gate),
    [...context.approvals, approval],
    policyContext(context.config, task, gate, { members: context.members, subject })
  );
  const recorded: DomainEvent = {
    type: 'approval_recorded',
    gate,
    subject,
    memberId: member.id,
    satisfied: result.satisfied,
    pending: result.pending,
    waived: result.waived
  };
  // Approved again while others are still missing, there is nothing new to record.
  if (!result.satisfied) return ok(task, hasApproved(context, approval) ? [] : [recorded]);
  const [moved, stageEvent] = moveTo(task, gate === 'spec_review' ? 'ready' : 'merging');
  // An approved split opens its sub-tasks (the store does, with the event); the task is then
  // built through them and never itself.
  const opens: DomainEvent[] =
    gate === 'spec_review' && task.splitProposed
      ? [{ type: 'split_approved', version: task.specVersion }]
      : [];
  return ok(moved, [recorded, ...opens, stageEvent]);
};

export const proposeApproval: Handler<'propose_approval'> = (task, _command, actor, context) => {
  if (actor.kind !== 'member' || !actor.via) return fail('not_allowed');
  const allowed = approvalFor(task, actor, context);
  if (!allowed.ok) return fail(allowed.error);
  const proposal = { gate: allowed.gate, subject: allowed.subject, memberId: actor.memberId };
  // Proposed again, or already approved by the member, there is nothing to wait for: nothing new
  // to record.
  const open = (context.proposals ?? []).some((other) => sameProposal(other, proposal));
  return ok(
    task,
    open || hasApproved(context, proposal) ? [] : [{ type: 'approval_proposed', ...proposal }]
  );
};

export const discardProposal: Handler<'discard_proposal'> = (task, _command, actor, context) => {
  if (actor.kind !== 'member') return fail('not_allowed');
  const mine = (context.proposals ?? []).find((proposal) => proposal.memberId === actor.memberId);
  if (!mine) return fail('no_proposal');
  const { gate, subject, memberId } = mine;
  return ok(task, [{ type: 'approval_proposal_discarded', gate, subject, memberId }]);
};

export const requestChanges: Handler<'request_changes'> = (task, command, actor, context) => {
  if (task.stage !== 'spec_review' && task.stage !== 'verifying') return fail('wrong_stage');
  const member = memberFor(actor, context);
  // Sending the work back is for the people the gate's policy names, as approving it is.
  if (member === undefined || !canRequestChanges(task, context, member)) return fail('not_allowed');
  const why: DomainEvent = { type: 'changes_requested', stage: task.stage, note: command.note };
  if (task.stage === 'verifying')
    return withWordsOf(backToBuilding(task, context, why), context, member, command.note);
  const [moved, stageEvent] = moveTo(task, 'speccing');
  return withWordsOf(ok(moved, [why, stageEvent]), context, member, command.note);
};
