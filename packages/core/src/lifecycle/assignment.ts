import type { Lane } from '../lanes';
import { buildsTask, can } from '../permissions';
import type { Actor } from './actors';
import { buildRoleFor } from './agent-roles';
import type { Command } from './commands';
import {
  fail,
  memberCan,
  memberFor,
  moveTo,
  ok,
  type DecideContext,
  type DecisionError,
  type Handler
} from './decision';
import { humanBuildReason } from './gates';
import type { Assignee, Task } from './task';

/** Whether the actor is the one the task is assigned to, so it may report the build. */
export const isAssignee = (assignee: Assignee, actor: Actor): boolean =>
  (assignee.kind === 'agent' && actor.kind === 'agent' && actor.role === assignee.role) ||
  (assignee.kind === 'member' && actor.kind === 'member' && actor.memberId === assignee.memberId);

/** Why this assignee may not be given the build now; `null` when they may. */
const assigneeRefusal = (
  task: Task,
  lane: Lane,
  { assignee, openInLane }: Extract<Command, { type: 'dispatch' }>,
  context: DecideContext
): DecisionError | null => {
  if (assignee.kind === 'member') {
    const member = context.members.find((candidate) => candidate.id === assignee.memberId);
    return member !== undefined && can(member, 'build') ? null : 'not_allowed';
  }
  const settings = context.config.lanes[lane];
  if (assignee.role !== buildRoleFor(task.kind)) return 'not_allowed';
  if (!settings.agentsBuild) return 'agents_cannot_build_lane';
  if (humanBuildReason(context.config, task) !== null) return 'needs_developer';
  return openInLane >= settings.wip ? 'wip_limit' : null;
};

/**
 * Why a ready task is not to be built, whoever would build it: it waits for other tasks, or it was
 * split into sub-tasks, which are built in its place, also when it was left without any.
 */
const notToBuild = (task: Task, context: DecideContext): DecisionError | null => {
  if (context.buildWait) return 'awaiting_tasks';
  return task.splitProposed ? 'split_proposed' : null;
};

export const dispatch: Handler<'dispatch'> = (task, command, actor, context) => {
  if (task.stage !== 'ready') return fail('wrong_stage');
  if (actor.kind !== 'engine') return fail('not_allowed');
  if (task.lane === null) return fail('no_lane');
  // Agents build in a project only once its agent docs exist, so they reuse what is there.
  if (task.kind === 'request' && context.onboardingOpen) return fail('awaiting_onboarding');
  const refusal = notToBuild(task, context) ?? assigneeRefusal(task, task.lane, command, context);
  if (refusal) return fail(refusal);
  const [moved, stageEvent] = moveTo(task, 'building', { assignee: command.assignee });
  return ok(moved, [stageEvent, { type: 'assigned', assignee: command.assignee }]);
};

export const claim: Handler<'claim'> = (task, _command, actor, context) => {
  const builder = memberFor(actor, context);
  if (actor.kind !== 'member' || !builder || !buildsTask(builder, task)) return fail('not_allowed');
  const assignee: Assignee = { kind: 'member', memberId: actor.memberId };
  if (task.stage === 'ready') {
    // Order holds for work people build too: a waiting task is claimed once it waits for nothing.
    const refusal = notToBuild(task, context);
    if (refusal) return fail(refusal);
    const [moved, stageEvent] = moveTo(task, 'building', { assignee });
    return ok(moved, [stageEvent, { type: 'assigned', assignee }]);
  }
  // Taking a build over from the agent is anyone's who may build; from another person, only
  // someone who may steer the work.
  if (task.stage === 'building') {
    if (task.assignee?.kind === 'member' && !memberCan(actor, context, 'steer'))
      return fail('not_allowed');
    return ok({ ...task, assignee }, [{ type: 'assigned', assignee }]);
  }
  return fail('wrong_stage');
};

export const release: Handler<'release'> = (task, _command, actor, context) => {
  if (task.stage !== 'building') return fail('wrong_stage');
  const isBuilder =
    actor.kind === 'member' &&
    task.assignee?.kind === 'member' &&
    task.assignee.memberId === actor.memberId;
  if (!isBuilder && !memberCan(actor, context, 'steer')) return fail('not_allowed');
  const [moved, stageEvent] = moveTo(task, 'ready', { assignee: null });
  return ok(moved, [stageEvent, { type: 'assigned', assignee: null }]);
};
