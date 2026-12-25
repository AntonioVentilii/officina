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
 * The requirements a gate shows people. The floor folds into an owner requirement only when that one
 * is not waived: an owner requirement waived for want of an owner leaves the floor to read.
 */
const shownRequirements = (
  policy: Policy,
  userVisible: boolean,
  isWaived: (requirement: Requirement) => boolean
) => {
  const applicable = applicableRequirements(policy, userVisible);
  const meetable = applicable.filter((requirement) => !isWaived(requirement));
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
const skippedGate = (row: BoardTaskRow, gate: Gate): string | null => {
  if (gate !== 'verifying') return null;
  if (row.mergedEarly) return MERGED_EARLY_GATE;
  return row.autoVerified ? AUTO_VERIFIED_GATE : null;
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

/** One line of a gate: who may meet a requirement, and which of them approved. */
interface RequirementView {
  readonly label: string;
  readonly who: readonly { readonly id: string; readonly approved: boolean }[];
  readonly waived: boolean;
}

/**
 * The lines of a gate already passed. Its requirements are read from the task as it is now, and the
 * lane, a guard or a role may have changed since: one nobody met is not asked any more, one waived
 * then is still shown, and whoever approved without meeting one of today's is still named.
 */
const asPassed = (
  lines: readonly RequirementView[],
  approved: ReadonlySet<string>,
  waivedThen: readonly Requirement[]
): RequirementView[] => {
  const kept = lines.filter(({ waived, who }) => waived || who.some((person) => person.approved));
  const named = new Set(kept.flatMap(({ who }) => who.map(({ id }) => id)));
  const others = [...approved].filter((id) => !named.has(id));
  const labels = new Set(kept.map(({ label }) => label));
  return [
    ...kept,
    ...waivedThen
      .map(describeRequirement)
      .filter((label) => !labels.has(label))
      .map((label) => ({ label, who: [], waived: true })),
    ...(others.length
      ? [{ label: 'approved by', who: others.map((id) => ({ id, approved: true })), waived: false }]
      : [])
  ];
};

/**
 * The people of a task: who asked for it, who the approval policy expects at each gate (the
 * lane's policy plus what the chooser added, and the maintainer floor) with who already approved,
 * whom the chooser asked to check, and who merges. A gate already passed shows who approved it and
 * what it waived then. The requester approves only where a requirement names them, or where the
 * project lets them meet their own gates.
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
        const isWaived = (requirement: Requirement) =>
          waivedThen
            ? waivedThen.some((other) => sameRequirement(other, requirement))
            : requirement !== APPROVAL_FLOOR && eligibleMembers(requirement, context).length === 0;
        const skipped = skippedGate(row, gate);
        // Nobody was asked to check a skipped result, so it names no approvers.
        const shown = skipped ? [] : shownRequirements(policy, row.userVisible, isWaived);
        const lines = shown.map((requirement): RequirementView => {
          const waived = isWaived(requirement);
          const eligible = waived ? [] : eligibleMembers(requirement, context);
          return {
            label: describeRequirement(requirement),
            who: eligible.map(({ id }) => ({ id, approved: approved.has(id) })),
            waived
          };
        });
        return {
          gate,
          does,
          current: row.stage === gate,
          skipped,
          requirements: (waivedThen && !skipped
            ? asPassed(lines, approved, waivedThen)
            : lines
          ).map(({ label, who, waived }) => ({
            label,
            // Each person says whether they approved: a name alone could be two members.
            who: who.map((person) => ({ name: name(person.id), approved: person.approved })),
            waived
          })),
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
      by: mergedBy(row.approvalPlans.verifying, config.ok ? config.config : null),
      who: facts.members.filter((member) => can(member, 'merge')).map((member) => name(member.id))
    }
  };
};
