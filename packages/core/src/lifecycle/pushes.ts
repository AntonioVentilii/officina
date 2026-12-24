import { isAgentDocsPath } from '../agent-docs';
import { diffHold } from '../allowance';
import { describeUnlisted, unlistedFiles } from '../catalogs';
import { secretFiles } from '../guards';
import { computeLane, redPaths, stricterLane, type Lane } from '../lanes';
import { buildsTask } from '../permissions';
import type { Role } from '../roles';
import { isAssignee } from './assignment';
import type { Blocked } from './blocked';
import type { PushedHead } from './commands';
import {
  fail,
  memberFor,
  moveTo,
  ok,
  type DecideContext,
  type Decision,
  type Handler
} from './decision';
import type { DomainEvent, Guardrail } from './events';
import { backToBuilding } from './fix-rounds';
import { guardedBy } from './owner-hold';
import { GITHUB_REVIEWABLE } from './stages';
import type { Task } from './task';

const pushedEvent = (head: PushedHead): Extract<DomainEvent, { type: 'pushed' }> => ({
  type: 'pushed',
  headSha: head.headSha,
  changedPaths: head.changedPaths,
  diffLines: head.diffLines
});

/** A guardrail that holds a pushed head for a person, what it found, and whom it asks. */
interface Hold {
  readonly guardrail: Extract<Guardrail, 'secret_files' | 'red_paths' | 'outside_agent_docs'>;
  readonly found: readonly string[];
  readonly question: string;
  readonly askedOf: Role;
}

/**
 * The guardrail a pushed head trips that only a person can clear, if any. Secrets hold whoever
 * pushed; the paths an agent may not change, and the agent docs an onboarder must keep to, hold
 * while an agent carries the work on, since it is who would build on that head.
 */
const holdFor = (task: Task, head: PushedHead, context: DecideContext, lane: Lane): Hold | null => {
  // A secret committed to the branch must never reach a pull request people or bots read.
  const secrets = secretFiles(head.changedPaths);
  if (secrets.length)
    return {
      guardrail: 'secret_files',
      found: secrets,
      askedOf: 'owner',
      question: `The branch adds or changes files that hold secrets: ${secrets.join(', ')}. Remove them from the branch and its history, rotate anything exposed, then answer to build again, or cancel the task.`
    };
  if (task.assignee?.kind !== 'agent') return null;
  if (!context.config.lanes[lane].agentsBuild) {
    const touched = redPaths(head.changedPaths, context.config.laneMatcher);
    // A config may keep agents out of another lane too, which no red path explains.
    const [found, why] = touched.length
      ? [touched, `The branch changes paths an agent may not change: ${touched.join(', ')}.`]
      : [[`${lane} lane`], `The branch is in the ${lane} lane, where agents may not build.`];
    return {
      guardrail: 'red_paths',
      found,
      askedOf: 'owner',
      question: `${why} Answer, then claim the build, or cancel the task.`
    };
  }
  const outside =
    task.kind === 'onboarding'
      ? head.changedPaths.filter((path) => !isAgentDocsPath(context.config, path))
      : [];
  if (outside.length === 0) return null;
  return {
    guardrail: 'outside_agent_docs',
    found: outside,
    askedOf: 'maintainer',
    question: `The branch changes files outside the agent docs: ${outside.join(', ')}. Answer to let an agent build it again (you can then claim the build), or cancel the task.`
  };
};

/**
 * Takes a pushed head into a task that is building: the lane from the real diff (the stricter
 * one wins), then the guardrails, then review. The task's assignee decides which guardrails apply,
 * since it is who carries the work on: the paths an agent may not change, and the agent docs an
 * onboarder must keep to, hold for whoever pushed.
 */
const landPush = (
  task: Task,
  head: PushedHead,
  context: DecideContext,
  ...before: DomainEvent[]
): Decision => {
  const actual = computeLane(head.changedPaths, context.config.laneMatcher);
  const lane = stricterLane(task.lane ?? 'standard', actual);
  const [guards, guardEvents] = guardedBy(task, context, head.changedPaths);
  const pushed: DomainEvent[] = [...before];
  if (lane !== task.lane) pushed.push({ type: 'lane_changed', from: task.lane, to: lane });
  pushed.push(...guardEvents);
  task = { ...task, guards };

  const held = holdFor(task, head, context, lane);
  if (held) {
    const blocked: Blocked = { question: held.question, askedOf: { role: held.askedOf } };
    const [moved, stageEvent] = moveTo(task, 'ready', { lane, assignee: null, blocked });
    return ok(moved, [
      ...pushed,
      { type: 'guardrail_tripped', guardrail: held.guardrail, details: held.found.join(', ') },
      stageEvent,
      { type: 'assigned', assignee: null },
      { type: 'blocked', blocked }
    ]);
  }

  // A new shared file nobody listed is the duplication of tomorrow: the builder lists it first.
  const unlisted = unlistedFiles(
    context.config.docs.standards.catalogs,
    head.addedPaths,
    head.catalogPages
  );
  if (unlisted.length) {
    return backToBuilding({ ...task, lane, headSha: head.headSha }, context, ...pushed, {
      type: 'guardrail_tripped',
      guardrail: 'unlisted_files',
      details: describeUnlisted(unlisted)
    });
  }

  // Last, so a head whose size a person allows has passed everything else and can go to review.
  const tooLarge = diffHold(context.config, task, lane, head);
  if (tooLarge) {
    const { blocked, details } = tooLarge;
    return ok({ ...task, lane, blocked }, [
      ...pushed,
      { type: 'guardrail_tripped', guardrail: 'diff_too_large', details },
      { type: 'blocked', blocked }
    ]);
  }

  const [moved, stageEvent] = moveTo(task, 'reviewing', {
    lane,
    headSha: head.headSha,
    reviews: {}
  });
  return ok(moved, [...pushed, stageEvent]);
};

export const push: Handler<'push'> = (task, command, actor, context) => {
  if (task.stage !== 'building') return fail('wrong_stage');
  const assignee = task.assignee;
  if (assignee === null || !isAssignee(assignee, actor)) return fail('not_allowed');
  // A person hands in only while they may still build the task they claimed.
  if (actor.kind === 'member') {
    const builder = memberFor(actor, context);
    if (!builder || !buildsTask(builder, task)) return fail('not_allowed');
  }

  return landPush(task, command, context, pushedEvent(command));
};

export const unchanged: Handler<'unchanged'> = (task, command, actor) => {
  // Only a fix round has a head to keep; a first round that changes nothing has built nothing.
  if (task.stage !== 'building' || task.headSha === null) return fail('wrong_stage');
  if (task.assignee === null || !isAssignee(task.assignee, actor)) return fail('not_allowed');
  const [moved, stageEvent] = moveTo(task, 'reviewing', { reviews: {} });
  return ok(moved, [
    { type: 'build_unchanged', headSha: task.headSha, note: command.note },
    stageEvent
  ]);
};

export const outsidePush: Handler<'outside_push'> = (task, command, actor, context) => {
  if (!GITHUB_REVIEWABLE.has(task.stage)) return fail('wrong_stage');
  if (actor.kind !== 'engine') return fail('not_allowed');
  if (command.headSha === task.headSha) return fail('stale_head');
  // Back to the build stage first, so the new head goes through the same checks as the
  // builder's own push; reviews, plans and approvals of the old head no longer stand for it.
  const [building, stageEvent] = moveTo(task, 'building');
  return landPush(building, command, context, stageEvent, {
    ...pushedEvent(command),
    outside: true
  });
};
