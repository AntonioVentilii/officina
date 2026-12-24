import { can } from '../permissions';
import type { Member } from '../roles';
import type { Blocked } from './blocked';
import { fail, memberCan, memberFor, moveTo, ok, type Handler } from './decision';
import type { DomainEvent } from './events';
import type { Task } from './task';

/** Whether a held question is the requester's own to answer. */
const isRequestersQuestion = (blocked: Blocked, requesterId: string): boolean =>
  'memberId' in blocked.askedOf && blocked.askedOf.memberId === requesterId;

/** The answer recorded for an interview question that was skipped: nobody wrote one. */
export const SUBMITTED_AS_IS = '(submitted as is)';

type SubmitFacts = Pick<Task, 'stage' | 'paused' | 'blocked' | 'requesterId'>;

/** Whether a person may send a request on: its requester or someone who triages, who may request. */
const sendsRequest = (task: SubmitFacts, member: Member): boolean =>
  can(member, 'request') && (member.id === task.requesterId || can(member, 'triage'));

/**
 * What keeps a request from being sent on as it is: a pause, or a question held for anyone but
 * its requester (the owner, for a guarded request), which stays until they answer. Only the
 * interview's own question to the requester can be skipped.
 */
const submitHold = (task: SubmitFacts): 'paused' | 'blocked' | null => {
  if (task.paused) return 'paused';
  return task.blocked && !isRequestersQuestion(task.blocked, task.requesterId) ? 'blocked' : null;
};

/** Whether a member may send a request on as it is now, for the lifecycle and the board alike. */
export const canSubmitRequest = (task: SubmitFacts, member: Member): boolean =>
  task.stage === 'request' && sendsRequest(task, member) && submitHold(task) === null;

export const submitRequest: Handler<'submit_request'> = (task, _command, actor, context) => {
  if (task.stage !== 'request') return fail('wrong_stage');
  const member = memberFor(actor, context);
  // The interviewer submits a request once it is specific enough; people can submit it as is.
  const allowed =
    (actor.kind === 'agent' && actor.role === 'interviewer') ||
    (member !== undefined && sendsRequest(task, member));
  if (!allowed) return fail('not_allowed');
  const hold = submitHold(task);
  if (hold) return fail(hold);
  // Submitting as is closes an open interview question: triage decides with what is there.
  const [moved, event] = moveTo(task, 'triage', { blocked: null });
  const events: DomainEvent[] = task.blocked
    ? [{ type: 'unblocked', answer: SUBMITTED_AS_IS }, event]
    : [event];
  return ok(moved, events);
};

export const accept: Handler<'accept'> = (task, _command, actor, context) => {
  if (task.stage !== 'triage') return fail('wrong_stage');
  if (!memberCan(actor, context, 'triage')) return fail('not_allowed');
  const [moved, event] = moveTo(task, 'speccing');
  return ok(moved, [event]);
};

export const decline: Handler<'decline'> = (task, command, actor, context) => {
  if (task.stage !== 'triage') return fail('wrong_stage');
  if (!memberCan(actor, context, 'triage')) return fail('not_allowed');
  const [moved, event] = moveTo(task, 'declined');
  return ok(moved, [event, { type: 'closed', stage: 'declined', reason: command.reason }]);
};
