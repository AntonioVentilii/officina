import { can } from '../permissions';
import { fail, memberFor, moveTo, ok, type Handler } from './decision';

export const cancel: Handler<'cancel'> = (task, command, actor, context) => {
  const member = memberFor(actor, context);
  // The engine closes an onboarding task itself once every page it would write is on the
  // default branch; every other cancellation is a person's decision.
  const allowed =
    (actor.kind === 'engine' && task.kind === 'onboarding') ||
    (member !== undefined &&
      (can(member, 'steer') || (member.id === task.requesterId && can(member, 'request'))));
  if (!allowed) return fail('not_allowed');
  const [moved, event] = moveTo(task, 'cancelled', { assignee: null, blocked: null });
  return ok(moved, [event, { type: 'closed', stage: 'cancelled', reason: command.reason }]);
};

export const closeParent: Handler<'close_parent'> = (task, command, actor) => {
  // Its work merged through its sub-tasks, so it closes even while held or paused.
  if (actor.kind !== 'engine') return fail('not_allowed');
  const [moved, stageEvent] = moveTo(task, 'done', { assignee: null, blocked: null });
  return ok(moved, [{ type: 'subtasks_merged', subtasks: command.subtasks }, stageEvent]);
};
