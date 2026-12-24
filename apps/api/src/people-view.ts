import {
  APPROVAL_FLOOR,
  applicableRequirements,
  buildsTask,
  can,
  effectivePolicy,
  eligibleMembers,
  gateSubject,
  parseProjectConfig,
  policyContext,
  sameRequirement,
  type Approval,
  type Eligibility,
  type Gate,
  type Policy,
  type Requirement
} from '@officina/core';
import { domainEventOf, type BoardTaskRow, type TaskEventRow } from '@officina/db';
import { mergedBy } from './approval-view';
import { buildReasonFor } from './confidential';
import { describeRequirement, readable } from './labels';
import type { ProjectFacts } from './project-facts';
import type { BoardViewer } from './viewer';

/**
 * The requirements a gate shows people. The floor folds into an owner requirement only when someone
 * can meet that one: an owner requirement waived for want of an owner leaves the floor to read.
 */
const shownRequirements = (policy: Policy, userVisible: boolean, context: Eligibility) => {
  const applicable = applicableRequirements(policy, userVisible);
  const meetable = applicable.filter(
    (requirement) =>
      requirement === APPROVAL_FLOOR || eligibleMembers(requirement, context).length > 0
  );
  const collapsed = readable(meetable);
  return applicable.filter(
    (requirement) => !meetable.includes(requirement) || collapsed.includes(requirement)
  );
};

/** Each human gate, in order, with what the people it names do there. */
const GATE_PEOPLE = [
  { gate: 'spec_review', does: 'Approve the plan' },
  { gate: 'verifying', does: 'Check the result' }
] as const satisfies readonly { gate: Gate; does: string }[];

/** What a result's gate says when the lifecycle let it skip people's check (`canAutoVerify`). */
const AUTO_VERIFIED_GATE = "skipped: a low-risk change the agents and GitHub's checks reviewed";

/** What a result's gate says when its pull request merged on GitHub before anyone checked it. */
const MERGED_EARLY_GATE =
  'skipped: the pull request was merged on GitHub before anyone verified it';

/** Why a gate was skipped, or `null`: only the result's check can be, and only these two ways. */
const skippedGate = (
  row: BoardTaskRow,
  gate: Gate,
  events: readonly TaskEventRow[]
): string | null => {
  if (gate !== 'verifying') return null;
  if (row.mergedEarly) return MERGED_EARLY_GATE;
  // Of this head only: one that a fix round replaced says nothing about the next.
  const subject = gateSubject(row, gate);
  return events
    .map(domainEventOf)
    .some((event) => event.type === 'auto_verified' && event.subject === subject)
    ? AUTO_VERIFIED_GATE
    : null;
};

/**
 * What was waived when a gate passed for its current subject, or `null` while it has not passed. A
 * gate already passed reads as it was decided then, not with the members who joined since.
 */
const waivedWhenPassed = (
  events: readonly TaskEventRow[],
  gate: Gate,
  subject: string | null
): readonly Requirement[] | null => {
  const passed = events
    .map(domainEventOf)
    .filter(
      (event) =>
        event.type === 'approval_recorded' &&
        event.gate === gate &&
        event.subject === subject &&
        event.satisfied
    )
    .at(-1);
  return passed?.type === 'approval_recorded' ? passed.waived : null;
};

/** Whether the merge waits for a person: handed to them since the task, or its head, got there. */
const leftToAPerson = (row: BoardTaskRow, events: readonly TaskEventRow[]): boolean => {
  if (row.stage !== 'merging' || row.autoMergeOn) return false;
  const gotThere = events.findLastIndex(
    ({ type, payload }) =>
      type === 'head_carried' || (type === 'stage_changed' && payload.to === 'merging')
  );
  return events.slice(gotThere + 1).some(({ type }) => type === 'awaiting_merge');
};

/**
 * The people of a task: who asked for it, who the approval policy expects at each gate (the
 * lane's policy plus what the chooser added, and the maintainer floor) with who already approved,
 * whom the chooser asked to check, and who merges. A gate already passed shows what it waived then.
 * The requester approves only where a requirement names them, or where the project lets them meet
 * their own gates.
 */
export const peopleView = (
  row: BoardTaskRow,
  viewer: BoardViewer,
  facts: ProjectFacts,
  recorded: { readonly approvals: readonly Approval[]; readonly events: readonly TaskEventRow[] }
) => {
  const config = parseProjectConfig(facts.rawConfig);
  const name = (id: string) => facts.names.get(id) ?? 'a former member';
  const gates = config.ok
    ? GATE_PEOPLE.map(({ gate, does }) => {
        const subject = gateSubject(row, gate);
        const approved = new Set(
          recorded.approvals
            .filter((approval) => subject !== null && approval.subject === subject)
            .map((approval) => approval.memberId)
        );
        const context = policyContext(config.config, row, gate, {
          members: facts.members,
          subject: subject ?? ''
        });
        const policy = effectivePolicy(config.config, row, gate);
        const waivedThen = waivedWhenPassed(recorded.events, gate, subject);
        const skipped = skippedGate(row, gate, recorded.events);
        // Nobody was asked to check a skipped result, so it names no approvers.
        const shown = skipped ? [] : shownRequirements(policy, row.userVisible, context);
        return {
          gate,
          does,
          current: row.stage === gate,
          skipped,
          requirements: shown.map((requirement) => {
            const waived = waivedThen
              ? waivedThen.some((other) => sameRequirement(other, requirement))
              : eligibleMembers(requirement, context).length === 0 &&
                requirement !== APPROVAL_FLOOR;
            const eligible = waived ? [] : eligibleMembers(requirement, context);
            return {
              label: describeRequirement(requirement),
              // Each person says whether they approved: a name alone could be two members.
              who: eligible.map((member) => ({
                name: name(member.id),
                approved: approved.has(member.id)
              })),
              waived
            };
          }),
          asked: (row.approvalPlans[gate]?.verifiers ?? []).map((verifier) =>
            name(verifier.memberId)
          )
        };
      })
    : [];
  const byPerson = buildReasonFor(facts.config, row, viewer);
  const developers = facts.members
    .filter((member) => buildsTask(member, row))
    .map((member) => name(member.id));
  return {
    requester: row.requesterName,
    gates,
    build: byPerson
      ? { by: 'person' as const, reason: byPerson, who: developers }
      : { by: 'agent' as const, reason: null, who: [] },
    merge: {
      by: leftToAPerson(row, recorded.events)
        ? ('person' as const)
        : mergedBy(row.approvalPlans.verifying, config.ok ? config.config : null),
      who: facts.members.filter((member) => can(member, 'merge')).map((member) => name(member.id))
    }
  };
};
