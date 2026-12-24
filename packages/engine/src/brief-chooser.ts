import type { ApprovalPlan, Gate, Requirement } from '@officina/core';
import { touchedFiles } from './brief-text';

export interface ChooserContext {
  readonly gate: Gate;
  readonly lane: string;
  readonly userVisible: boolean;
  readonly lanePolicy: readonly Requirement[];
  readonly previousPlan: ApprovalPlan | null;
  readonly members: readonly {
    readonly id: string;
    readonly name: string;
    readonly role: string;
    readonly domains: readonly string[];
  }[];
  readonly requesterName: string;
  /** The project's `pull_request.auto_merge`: whether `approval.merge: auto` can take effect. */
  readonly autoMergeAllowed: boolean;
}

const describe = (requirement: Requirement) =>
  'role' in requirement
    ? `a ${requirement.role}`
    : 'domain' in requirement
      ? `a \`${requirement.domain}\` approver${requirement.when ? ' (only if user-visible)' : ''}`
      : 'the requester';

/** At spec review the chooser also decides whether a person builds it instead of the agent. */
const buildChoice = (gate: Gate): string | null =>
  gate === 'spec_review'
    ? 'Set `approval.build` to `person`, with `approval.buildReason`, when the work is too big or too risky for the build agent: a large port of a design into the app, a change across many areas, anything that needs judgement on the spot. A developer then claims the build. Leave it `agent` otherwise. A plan that asked for a person keeps it.'
    : null;

export const chooserSections = (
  context: ChooserContext,
  changedPaths: readonly string[]
): string[] => [
  `## Your decision: the approval plan for ${context.gate === 'spec_review' ? 'the spec' : 'the result'}`,
  [
    context.gate === 'spec_review'
      ? 'Nothing is built yet: judge the risk from the spec above and the code it will touch. Do not write a checklist.'
      : 'Judge from the spec and the real diff on the task branch against the default branch. Write the checklist for the people who verify.',
    `Lane: \`${context.lane}\`. User-visible so far: ${context.userVisible ? 'yes' : 'no'}. Requester: ${context.requesterName}.`,
    `The lane already requires: ${context.lanePolicy.map(describe).join(', ') || 'a maintainer'}, and every gate needs at least one maintainer or owner.`,
    context.previousPlan
      ? `An earlier plan for this gate already added: ${context.previousPlan.extra.map((item) => describe(item.requirement)).join(', ') || 'nothing'}. Those stay whatever you decide.`
      : null,
    context.gate === 'verifying'
      ? context.autoMergeAllowed
        ? 'This project lets GitHub merge a result on its own once the branch rules pass. Set `approval.merge` to `auto` only when nobody needs to choose the moment it lands: low risk, nothing to coordinate with it (a release, an announcement, a data migration) and easy to undo. Otherwise leave it `person`.'
        : 'In this project a person always merges: leave `approval.merge` as `person`.'
      : null,
    buildChoice(context.gate),
    touchedFiles(changedPaths)
  ]
    .filter(Boolean)
    .join('\n\n'),
  `## Project members\n\n${context.members.map((member) => `- \`${member.id}\` ${member.name}, ${member.role}${member.domains.length ? `, domains: ${member.domains.join(', ')}` : ''}`).join('\n')}`
];
