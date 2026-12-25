import {
  applicableRequirements,
  effectivePolicy,
  eligibleMembers,
  evaluatePolicy,
  gatePlanned,
  gateSubject,
  isGate,
  parseProjectConfig,
  policyContext,
  type Gate,
  type ProjectConfig,
  type Requirement
} from '@officina/core';
import { listApprovedSubjects, type BoardTaskRow } from '@officina/db';
import type { Pool } from 'pg';
import { describeRequirement, readable } from './labels';
import type { ProjectFacts } from './project-facts';

export interface ApprovalState {
  readonly gate: Gate;
  readonly planned: boolean;
  readonly pending: readonly Requirement[];
  readonly waived: readonly Requirement[];
  readonly approvedBy: readonly string[];
  /** Every member who approved the subject, whether or not the policy counts it. */
  readonly approverIds: readonly string[];
  /** The members whose approval would meet a pending requirement. */
  readonly canApprove: readonly string[];
}

/**
 * Where the task's gate stands: whether the approval chooser has planned its subject, who must
 * still approve, and who has. `null` when the task is not at a gate. The board and `describeTask`
 * both read it.
 */
export const approvalState = async (
  pool: Pool,
  task: Pick<
    BoardTaskRow,
    | 'id'
    | 'stage'
    | 'lane'
    | 'approvalPlans'
    | 'requesterId'
    | 'userVisible'
    | 'specVersion'
    | 'headSha'
    | 'guards'
    | 'splitProposed'
  >,
  facts: Pick<ProjectFacts, 'members' | 'names' | 'rawConfig'>
): Promise<ApprovalState | null> => {
  if (!isGate(task.stage) || !task.lane) return null;
  const config = parseProjectConfig(facts.rawConfig);
  if (!config.ok) return null;
  const gate = task.stage;
  const subject = gateSubject(task, gate);
  // Until the approval chooser has planned this subject, nobody can approve it yet.
  if (!subject || !gatePlanned(task, gate))
    return {
      gate,
      planned: false,
      pending: [],
      waived: [],
      approvedBy: [],
      approverIds: [],
      canApprove: []
    };
  const approvals = await listApprovedSubjects(pool, task.id);
  const given = approvals.filter((approval) => approval.subject === subject);
  const context = policyContext(config.config, task, gate, { members: facts.members, subject });
  const policy = effectivePolicy(config.config, task, gate);
  const result = evaluatePolicy(policy, approvals, context);
  // Only approvals that count are shown as approvals: someone the policy does not name (or who may
  // not see a confidential task) can record one, but it meets nothing.
  const counting = new Set(
    applicableRequirements(policy, task.userVisible).flatMap((requirement) =>
      eligibleMembers(requirement, context).map((member) => member.id)
    )
  );
  return {
    gate,
    planned: true,
    pending: result.pending,
    waived: result.waived,
    approvedBy: given
      .filter((approval) => counting.has(approval.memberId))
      .map((approval) => facts.names.get(approval.memberId) ?? 'a former member'),
    approverIds: given.map((approval) => approval.memberId),
    canApprove: [
      ...new Set(
        result.pending.flatMap((requirement) =>
          eligibleMembers(requirement, context).map((member) => member.id)
        )
      )
    ]
  };
};

/** Where the gate stands as the task's page shows it. */
export const approvalView = (approval: ApprovalState) => ({
  gate: approval.gate,
  planned: approval.planned,
  pending: [...new Set(readable(approval.pending).map(describeRequirement))],
  waived: approval.waived.map(describeRequirement),
  approvedBy: approval.approvedBy
});

const DEPTH_LABELS = {
  glance: 'A careful read is enough',
  test: 'Try it by hand',
  device: 'Test it on a real device'
} as const;

/** Whether a person merges, or merged, whatever the plan said: they went first, or it was left to them. */
const leftToAPerson = (row: BoardTaskRow): boolean =>
  row.mergedEarly !== null ||
  ((row.stage === 'merging' || row.stage === 'done') && row.mergeLeftToPeople);

/** Who merges the result: the chooser's choice, unless the project or what happened since says otherwise. */
export const mergedBy = (row: BoardTaskRow, config: ProjectConfig | null) =>
  row.approvalPlans.verifying?.merge === 'auto' &&
  config?.pullRequest.autoMerge &&
  !leftToAPerson(row)
    ? ('auto' as const)
    : ('person' as const);

/** The approval chooser's plan for the gate the task is at (or the latest one), for people. */
export const planView = (row: BoardTaskRow, facts: ProjectFacts) => {
  const gate: Gate | null =
    row.stage === 'spec_review' ? 'spec_review' : row.approvalPlans.verifying ? 'verifying' : null;
  const plan = gate ? row.approvalPlans[gate] : undefined;
  if (!gate || !plan) return null;
  const config = parseProjectConfig(facts.rawConfig);
  return {
    gate,
    current: plan.subject === gateSubject(row, gate),
    merge: gate === 'verifying' ? mergedBy(row, config.ok ? config.config : null) : null,
    depth: plan.depth,
    depthLabel: DEPTH_LABELS[plan.depth],
    rationale: plan.rationale,
    extra: plan.extra.map((item) => ({
      label: describeRequirement(item.requirement),
      reason: item.reason
    })),
    verifiers: plan.verifiers.map((verifier) => ({
      name: facts.names.get(verifier.memberId) ?? 'a former member',
      reason: verifier.reason
    }))
  };
};
