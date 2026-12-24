import { PERMISSIONS, canAnswer, readsTask } from '../permissions';
import { applicableRequirements } from '../policies';
import type { ApproverRole } from '../roles';
import type { Actor } from './actors';
import type { Blocked } from './blocked';
import {
  fail,
  memberFor,
  moveTo,
  ok,
  type DecideContext,
  type Decision,
  type Handler
} from './decision';
import type { DomainEvent } from './events';
import { effectivePolicy } from './gates';
import { mergedEarlyText, type MergedEarly } from './merged-early';
import { heldForOwner } from './owner-hold';
import { WITH_PULL_REQUEST } from './stages';
import type { Task } from './task';

/** The task's own merge, the end of it, as before: a held or paused task waits for its hold. */
const mergedAtMerging = (task: Task, actor: Actor): Decision => {
  if (task.blocked) return fail('blocked');
  if (task.paused) return fail('paused');
  if (actor.kind !== 'engine') return fail('not_allowed');
  const [moved, event] = moveTo(task, 'done');
  return ok(moved, [event]);
};

/**
 * Whether only the owner may close a task whose pull request merged early: the result's check it
 * skipped asks for them (by the lane's policy, the chooser's plan or the task's guards), or the task
 * already waits on them. Closing it stands in for that check, so nobody below it may.
 */
const ownerDecidesEarlyMerge = (task: Task, context: DecideContext): boolean =>
  heldForOwner(task.blocked) ||
  applicableRequirements(effectivePolicy(context.config, task, 'verifying'), task.userVisible).some(
    (requirement) => 'role' in requirement && requirement.role === PERMISSIONS.publish
  );

/**
 * Records the early merge and holds the task, which stops every agent step, for `decider` and
 * above. A question it already held can no longer be answered, so only its words are kept, after
 * the merge's.
 */
const heldAfterEarlyMerge = (
  task: Task,
  mergedEarly: MergedEarly,
  decider: ApproverRole
): [Task, DomainEvent[]] => {
  const question = [
    `${mergedEarlyText(mergedEarly)} Officina stopped the agents' work on it and never undoes a merge. Close the task as done with a reason, which records that it skipped verification, or cancel it.`,
    ...(task.blocked ? [task.blocked.question] : [])
  ].join('\n\n');
  const blocked: Blocked = { question, askedOf: { role: decider } };
  return [
    { ...task, mergedEarly, blocked },
    [
      { type: 'pull_request_merged_early', ...mergedEarly },
      { type: 'blocked', blocked }
    ]
  ];
};

/**
 * The task's pull request merged on GitHub. At `merging` that is the end of the task; earlier, the
 * merge skipped the people's check, so it is recorded and the task held for whoever decides. A
 * task held or paused at `merging` waits as it always has.
 */
export const merged: Handler<'merged'> = (task, command, actor, context) => {
  if (task.stage === 'merging') return mergedAtMerging(task, actor);
  if (actor.kind !== 'engine') return fail('not_allowed');
  if (!WITH_PULL_REQUEST.has(task.stage) || task.headSha === null) return fail('wrong_stage');
  // A redelivered webhook or a second catch-up finds it already recorded.
  if (task.mergedEarly) return fail('merged_early');
  const { pullRequest, by, at } = command;
  const merge = { pullRequest, by, at, stage: task.stage };
  // The owner when the check it skipped was theirs, otherwise any maintainer.
  const decider = ownerDecidesEarlyMerge(task, context) ? PERMISSIONS.publish : 'maintainer';
  return ok(...heldAfterEarlyMerge(task, merge, decider));
};

/** Whoever may answer the early merge's hold closes the task as done, with their reason. */
export const closeMerged: Handler<'close_merged'> = (task, command, actor, context) => {
  if (!task.mergedEarly || !task.blocked) return fail('wrong_stage');
  const member = memberFor(actor, context);
  if (member === undefined || !canAnswer(member, task.blocked.askedOf)) return fail('not_allowed');
  if (!readsTask(member, task)) return fail('not_allowed');
  const [moved, event] = moveTo(task, 'done', { blocked: null, assignee: null });
  return ok(moved, [event, { type: 'closed', stage: 'done', reason: command.reason }]);
};
