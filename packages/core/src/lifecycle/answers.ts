import { allowsDiff, pickedAllowance, pickedSplit } from '../allowance';
import { answeredPart, asOneQuestion } from '../handoff-routes';
import { canAnswer, readsTask } from '../permissions';
import type { Member } from '../roles';
import type { AllowanceOffer, Blocked } from './blocked';
import type { Command } from './commands';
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
import { guardedByWords } from './owner-hold';
import type { DiffAllowance, Task } from './task';

/**
 * Allowing the size of the head the size check held takes that head in: it passed every other
 * check first, so it goes to review as pushed instead of being built again.
 */
const allowedHeadIn = (task: Task, offer: AllowanceOffer | null, events: DomainEvent[]) => {
  // Words in the answer that hold the task for the owner keep the head out too, so no pull request
  // opens for it before the owner has looked.
  if (task.blocked || !offer?.headSha || task.stage !== 'building') return ok(task, events);
  const [moved, stageEvent] = moveTo(task, 'reviewing', { headSha: offer.headSha, reviews: {} });
  return ok(moved, [...events, stageEvent]);
};

/**
 * The size check's Split, picked: the build stops and the task goes back to the spec agent for a
 * proposed split. Its branch and head stay as they are, so nothing pushed is lost.
 */
const splitAsked = (
  task: Task,
  command: Extract<Command, { type: 'answer' }>,
  member: Member,
  context: DecideContext
): Decision => {
  const [moved, stageEvent] = moveTo(task, 'speccing', {
    blocked: null,
    assignee: null,
    reviews: {},
    fixRounds: 0
  });
  const [guarded, guardEvents] = guardedByWords(moved, context, member, command.text);
  return ok(guarded, [
    { type: 'unblocked', answer: command.text },
    { type: 'split_asked' },
    ...(task.assignee ? [{ type: 'assigned' as const, assignee: null }] : []),
    stageEvent,
    ...guardEvents
  ]);
};

/**
 * A member answers the parts of a handoff asked of them while others still wait: those are marked
 * answered, the question waits on the rest, and the answer itself is in the thread. `null` when the
 * answer closes the whole question.
 */
const answeredInPart = (
  task: Task & { readonly blocked: Blocked },
  text: string,
  member: Member,
  context: DecideContext
): Decision | null => {
  const partly = answeredPart(task.blocked, member);
  if (!partly) return null;
  const answeredEvent: DomainEvent = {
    type: 'question_part_answered',
    needs: partly.needs,
    memberId: member.id
  };
  const [guarded, guardEvents] = guardedByWords(
    { ...task, blocked: partly.blocked },
    context,
    member,
    text
  );
  const hold = guarded.blocked;
  if (!hold || hold === partly.blocked) return ok(guarded, [answeredEvent, ...guardEvents]);
  // The words call for the owner: what is left joins their hold, asked of them as one question.
  const blocked: Blocked = {
    ...asOneQuestion(partly.blocked, hold.askedOf),
    question: `${hold.question}\n\n${partly.blocked.question}`
  };
  return ok({ ...guarded, blocked }, [
    answeredEvent,
    ...guardEvents.map((event): DomainEvent =>
      event.type === 'blocked' ? { type: 'blocked', blocked } : event
    )
  ]);
};

/** An answer that only clears the question, or also grants the size check's allowance. */
const unblockedBy = (
  task: Task & { readonly blocked: Blocked },
  command: Extract<Command, { type: 'answer' }>,
  member: Member,
  context: DecideContext
): Decision => {
  const offer = pickedAllowance(task.blocked, command.option);
  if (offer && !allowsDiff(member, offer.lane)) return fail('not_allowed');
  const allowance: DiffAllowance | null = offer
    ? { lines: offer.lines, lane: offer.lane, memberId: member.id }
    : null;
  const [unblocked, guardEvents] = guardedByWords(
    { ...task, blocked: null, ...(allowance ? { diffAllowance: allowance } : {}) },
    context,
    member,
    command.text
  );
  const events: DomainEvent[] = [
    { type: 'unblocked', answer: command.text },
    ...(allowance ? [{ type: 'diff_allowed' as const, ...allowance }] : []),
    ...guardEvents
  ];
  return allowedHeadIn(unblocked, offer, events);
};

/**
 * Answers the task's question. Picking the size check's option to allow more lines also grants that
 * allowance, which only whoever may allow it in the lane can pick.
 */
export const answer: Handler<'answer'> = (task, command, actor, context) => {
  // The merge is done on GitHub: only closing the task as done, or cancelling it, lifts its hold.
  if (task.mergedEarly) return fail('merged_early');
  if (!task.blocked) return fail('not_blocked');
  const member = memberFor(actor, context);
  if (member === undefined || !canAnswer(member, task.blocked.askedOf)) return fail('not_allowed');
  // An answer is written in the thread, and nobody writes where they may not read.
  if (!readsTask(member, task)) return fail('not_allowed');
  if (pickedSplit(task.blocked, command.option)) return splitAsked(task, command, member, context);
  const held = { ...task, blocked: task.blocked };
  return (
    answeredInPart(held, command.text, member, context) ??
    unblockedBy(held, command, member, context)
  );
};
