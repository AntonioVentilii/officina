import { guardsForHandoff } from '../guards';
import { handedQuestion } from '../hand-question';
import { asOneQuestion, domainHolders, routeHandoff, targetsOf } from '../handoff-routes';
import { can, readsTask } from '../permissions';
import { hasRole, type Role } from '../roles';
import type { Blocked } from './blocked';
import { fail, memberCan, memberFor, ok, type Handler } from './decision';
import { guardedByWords, withAdded } from './owner-hold';

/** Cents as people read an amount: `$20.00`. */
const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

/**
 * Who a question joined with Officina's own waits on: a role it was asked of when that ranks at
 * least as high, otherwise the joining question's role. Whoever answers it reads both, so it is
 * never left to a member or a domain's holders alone.
 */
const joinedAskedOf = (open: Blocked['askedOf'], role: Role): { readonly role: Role } => {
  const higher = targetsOf(open).find(
    (target): target is { readonly role: Role } => 'role' in target && hasRole(target, role)
  );
  return higher ?? { role };
};

export const holdForSpend: Handler<'hold_for_spend'> = (task, command, actor) => {
  if (actor.kind !== 'engine') return fail('not_allowed');
  const spent = dollars(command.spentCents);
  const limit = dollars(command.limitCents);
  const blocked: Blocked = {
    question: `Agent runs on this task have cost ${spent} since a maintainer last let them go on, over the limit of ${limit} per task. Answer to let them spend up to that much again, or cancel the task.`,
    askedOf: { role: 'maintainer' }
  };
  return ok({ ...task, blocked }, [
    {
      type: 'guardrail_tripped',
      guardrail: 'spend_limit',
      details: `${spent} spent, limit ${limit}`
    },
    { type: 'blocked', blocked }
  ]);
};

export const block: Handler<'block'> = (task, command, actor, context) => {
  if (task.blocked) return fail('already_blocked');
  const allowed = actor.kind !== 'member' || memberCan(actor, context, 'comment');
  if (!allowed) return fail('not_allowed');
  // A handoff is engine-routed from agent output, against who is in the project now; a
  // person's own question is a plain one.
  const handoff = actor.kind === 'member' ? undefined : command.handoff;
  const blocked: Blocked = {
    question: command.question,
    ...(handoff
      ? routeHandoff(handoff.needs, domainHolders(context.members, task))
      : { askedOf: command.askedOf }),
    ...(command.options?.length ? { options: command.options } : {})
  };
  // Needing a secret, access or publishing guards the task as asking for it would.
  const [guards, guardEvents] = withAdded(task, guardsForHandoff(handoff?.needs ?? []));
  return ok({ ...task, blocked, guards }, [...guardEvents, { type: 'blocked', blocked }]);
};

export const addQuestion: Handler<'add_question'> = (task, command, actor) => {
  if (actor.kind !== 'engine') return fail('not_allowed');
  const open = task.blocked;
  // Asked again, as a check that runs twice would, it changes nothing.
  if (open?.question.includes(command.question)) return fail('already_blocked');
  const blocked: Blocked = open
    ? {
        ...asOneQuestion(open, joinedAskedOf(open.askedOf, command.askedOf.role)),
        question: `${open.question}\n\n${command.question}`
      }
    : { question: command.question, askedOf: command.askedOf };
  return ok({ ...task, blocked }, [{ type: 'blocked', blocked }]);
};

export const guardWords: Handler<'guard_words'> = (task, command, actor, context) => {
  const member = memberFor(actor, context);
  if (member === undefined || !can(member, 'comment') || !readsTask(member, task))
    return fail('not_allowed');
  const [guarded, events] = guardedByWords(task, context, member, command.text);
  return ok(guarded, events);
};

export const handQuestion: Handler<'hand_question'> = (task, command, actor, context) => {
  if (!memberCan(actor, context, 'hand_question')) return fail('not_allowed');
  return handedQuestion(
    task,
    context.members.find((member) => member.id === command.memberId)
  );
};
