import type { Gate } from '../config';
import { GATE_ACTIONS, can } from '../permissions';
import { sameRequirement } from '../policies';
import type { ApprovalPlan, ExtraRequirement, MergeMode, PlanInput } from './approval-plan';
import { fail, memberCan, moveTo, ok, type DecideContext, type Handler } from './decision';
import type { DomainEvent } from './events';
import { canAutoVerify, gateSubject } from './gates';
import type { Task } from './task';

/** Who builds only gets stricter too: once a spec plan asked for a person, agents never build it. */
const plannedBuild = (
  gate: Gate,
  input: PlanInput,
  earlier: ApprovalPlan | undefined
): Pick<ApprovalPlan, 'build' | 'buildReason'> => {
  const byPerson = input.build === 'person' ? input : earlier?.build === 'person' ? earlier : null;
  return gate === 'spec_review' && byPerson
    ? { build: 'person', buildReason: byPerson.buildReason ?? 'The chooser asked for a person.' }
    : { build: 'agent' };
};

/**
 * Like approvals, the merge only gets stricter: once a plan for this gate asked for a person, a
 * later plan cannot hand the merge back to GitHub. The spec gate has nothing to merge.
 * A plan without the field predates the choice and counts as `person`.
 */
const plannedMerge = (task: Task, gate: Gate, input: PlanInput): MergeMode => {
  const earlier = task.approvalPlans[gate];
  return gate === 'verifying' &&
    input.merge === 'auto' &&
    (!earlier || earlier.merge === 'auto') &&
    task.guards.length === 0
    ? 'auto'
    : 'person';
};

/**
 * Records the chooser's plan for a gate. Requirements only accumulate across plans for the same
 * gate, so a later plan (after changes, or a manipulated one) can never lower the bar; people it
 * names must be members who may take that gate's action. `null` when the gate has nothing to plan
 * for yet.
 */
const withPlan = (
  task: Task,
  gate: Gate,
  input: PlanInput,
  context: DecideContext
): [Partial<Task>, Extract<DomainEvent, { type: 'approval_planned' }>] | null => {
  const subject = gateSubject(task, gate);
  if (subject === null) return null;
  const earlier = task.approvalPlans[gate];
  const extra = [...(earlier?.extra ?? [])];
  const added: ExtraRequirement[] = [];
  for (const item of input.extra) {
    if (extra.some((existing) => sameRequirement(existing.requirement, item.requirement))) continue;
    extra.push(item);
    added.push(item.requirement);
  }
  const verifiers = input.verifiers.filter((verifier) => {
    const member = context.members.find((candidate) => candidate.id === verifier.memberId);
    return member !== undefined && can(member, GATE_ACTIONS[gate]);
  });
  const plan: ApprovalPlan = {
    ...input,
    subject,
    extra,
    verifiers,
    merge: plannedMerge(task, gate, input),
    ...plannedBuild(gate, input, earlier)
  };
  return [
    { approvalPlans: { ...task.approvalPlans, [gate]: plan } },
    { type: 'approval_planned', gate, plan, added }
  ];
};

/** The event of a task that turned visible to users, or stopped being, if it did. */
const userVisibleChange = (task: Task, userVisible: boolean): DomainEvent[] =>
  userVisible !== task.userVisible ? [{ type: 'user_visible_changed', userVisible }] : [];

export const planApproval: Handler<'plan_approval'> = (task, command, actor, context) => {
  if (task.stage !== 'spec_review') return fail('wrong_stage');
  const allowed = (actor.kind === 'agent' && actor.role === 'chooser') || actor.kind === 'engine';
  if (!allowed) return fail('not_allowed');
  // A proposed split is decided as a split, never planned and approved as a spec.
  if (task.splitProposed) return fail('split_proposed');
  const planned = withPlan(task, 'spec_review', command.plan, context);
  if (!planned) return fail('no_head');
  const [changes, planEvent] = planned;
  const userVisible = task.userVisible || command.userVisible;
  return ok({ ...task, ...changes, userVisible }, [
    ...userVisibleChange(task, userVisible),
    planEvent
  ]);
};

export const choose: Handler<'choose'> = (task, command, actor, context) => {
  if (task.stage !== 'choosing') return fail('wrong_stage');
  const isMaintainer = memberCan(actor, context, 'steer');
  const allowed =
    (actor.kind === 'agent' && actor.role === 'chooser') || actor.kind === 'engine' || isMaintainer;
  if (!allowed) return fail('not_allowed');
  // Only a maintainer may mark a change as not user-visible, since that can drop a required approval.
  const userVisible = isMaintainer ? command.userVisible : task.userVisible || command.userVisible;
  const planned = withPlan(task, 'verifying', command.plan, context);
  if (!planned) return fail('no_head');
  const [changes, planEvent] = planned;
  const events = userVisibleChange(task, userVisible);
  if (canAutoVerify(context.config, { ...task, ...changes })) {
    const [moved, stageEvent] = moveTo(task, 'merging', { userVisible, ...changes });
    return ok(moved, [
      ...events,
      planEvent,
      { type: 'auto_verified', subject: planEvent.plan.subject },
      stageEvent
    ]);
  }
  const [moved, stageEvent] = moveTo(task, 'verifying', { userVisible, ...changes });
  return ok(moved, [...events, planEvent, stageEvent]);
};
