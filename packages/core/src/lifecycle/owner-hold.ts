import type { ProjectConfig } from '../config';
import { GUARD_LABELS, guardsForPaths, guardsInRequest, withGuards, type Guard } from '../guards';
import { targetsOf } from '../handoff-routes';
import { PERMISSIONS, can } from '../permissions';
import type { Member } from '../roles';
import type { Blocked } from './blocked';
import { ok, type DecideContext, type Decision } from './decision';
import type { DomainEvent } from './events';
import type { Task } from './task';

/** The task's guards once these are added, and the event when they grew. */
export const withAdded = (
  task: Task,
  added: readonly Guard[]
): [readonly Guard[], DomainEvent[]] => {
  const guards = withGuards(task.guards, added);
  return guards.length === task.guards.length
    ? [task.guards, []]
    : [guards, [{ type: 'guards_changed', guards }]];
};

/** The task's guards once these paths are counted, and the event when they grew. */
export const guardedBy = (
  task: Task,
  context: DecideContext,
  paths: readonly string[]
): [readonly Guard[], DomainEvent[]] =>
  withAdded(task, guardsForPaths(context.config.guards, paths));

/**
 * The question a guarded request waits on, asked of whoever may `publish`. Submitting as is cannot
 * skip it; the owner answers, and the request goes on like any other, or cancels it.
 */
export const ownerHold = (guards: readonly Guard[]): Blocked => ({
  question: `This request is about ${guards.map((guard) => GUARD_LABELS[guard]).join(', ')}. Agents never reveal secrets or confidential content, and never publish, deploy or change access on their own. The owner decides: answer to let the work go on, or cancel it.`,
  askedOf: { role: PERMISSIONS.publish }
});

/** Whether a held question already waits on whoever may `publish`, who alone lifts a hold. */
export const heldForOwner = (blocked: Blocked | null): blocked is Blocked =>
  blocked !== null &&
  targetsOf(blocked.askedOf).some(
    (target) => 'role' in target && target.role === PERMISSIONS.publish
  );

/** The guards a person's words on a task call for, by the request's rule, that it lacks so far. */
export const guardsAddedBy = (
  task: Pick<Task, 'guards'>,
  config: Pick<ProjectConfig, 'guards'>,
  text: string
): Guard[] =>
  guardsInRequest(text, config.guards.confidentialTerms).filter(
    (guard) => !task.guards.includes(guard)
  );

/**
 * What a person's words on a task (an answer or a comment) guard. Words that add a guard from
 * someone who may not `publish` hold the task for the owner, as a guarded request is born held,
 * unless it already waits on the owner.
 */
export const guardedByWords = (
  task: Task,
  context: DecideContext,
  member: Member,
  text: string
): [Task, DomainEvent[]] => {
  const added = guardsAddedBy(task, context.config, text);
  const [guards, events] = withAdded(task, added);
  if (!events.length) return [task, []];
  if (can(member, 'publish') || heldForOwner(task.blocked)) return [{ ...task, guards }, events];
  const blocked = ownerHold(added);
  return [{ ...task, guards, blocked }, [...events, { type: 'blocked', blocked }]];
};

/**
 * A decision that also carries what the person's words on it (a change request, review notes) guard,
 * applied once the task has moved, so a hold for the owner is never replaced by the move's question.
 */
export const withWordsOf = (
  decision: Decision,
  context: DecideContext,
  member: Member,
  text: string
): Decision => {
  if (!decision.ok) return decision;
  const [task, events] = guardedByWords(decision.task, context, member, text);
  return ok(task, [...decision.events, ...events]);
};
