import { isGate, type Gate, type Policy, type ProjectConfig } from '../config';
import { OWNER_GUARDS } from '../guards';
import { PERMISSIONS } from '../permissions';
import {
  applicableRequirements,
  distinctRequirements,
  eligibleMembers,
  policyContext
} from '../policies';
import type { Member } from '../roles';
import type { ApprovalPlan } from './approval-plan';
import type { Task } from './task';

/**
 * Why a person must build this task instead of an agent: its lane forbids agents, or the chooser
 * asked for a human developer at spec review. `null` when agents may build it.
 */
export const humanBuildReason = (
  config: ProjectConfig,
  task: Pick<Task, 'lane' | 'approvalPlans'>
): string | null => {
  if (task.lane && !config.lanes[task.lane].agentsBuild)
    return `Agents may not build changes in the ${task.lane} lane.`;
  const plan = task.approvalPlans.spec_review;
  return plan?.build === 'person' ? (plan.buildReason ?? null) : null;
};

export const gateSubject = (
  task: Pick<Task, 'specVersion' | 'headSha'>,
  gate: Gate
): string | null =>
  gate === 'spec_review' ? `spec:${task.specVersion}` : task.headSha && `sha:${task.headSha}`;

/**
 * The approval chooser's plan for what is at the gate now, if there is one. A plan outlives its
 * subject: a new spec version, or the split proposed in its place, is not what it was made for.
 */
export const currentPlan = (
  task: Pick<Task, 'specVersion' | 'headSha' | 'approvalPlans'>,
  gate: Gate
): ApprovalPlan | undefined => {
  const plan = task.approvalPlans[gate];
  return plan?.subject === gateSubject(task, gate) ? plan : undefined;
};

/**
 * Whether people may approve the gate's subject now: once the approval chooser planned it, or, for
 * a proposed split, at once, since a split is never planned and its lane's policy says who decides.
 */
export const gatePlanned = (
  task: Pick<Task, 'specVersion' | 'headSha' | 'approvalPlans' | 'splitProposed'>,
  gate: Gate
): boolean => {
  if (gateSubject(task, gate) === null) return false;
  return (gate === 'spec_review' && task.splitProposed) || currentPlan(task, gate) !== undefined;
};

/**
 * The lane's policy for a gate plus whatever the approval chooser added to it, each requirement
 * once: a lane that already asks for the owner gets no second owner from a guard.
 */
export const effectivePolicy = (
  config: ProjectConfig,
  task: Pick<Task, 'lane' | 'approvalPlans' | 'guards'>,
  gate: Gate
): Policy =>
  distinctRequirements([
    ...config.lanes[task.lane ?? 'standard'].approvals[gate],
    ...(task.approvalPlans[gate]?.extra.map((item) => item.requirement) ?? []),
    // Secrets, access and publishing always need whoever may `publish`, whatever the lane says.
    ...(needsOwner(task) ? [{ role: PERMISSIONS.publish }] : [])
  ]);

/** Whether the task's guards call for the owner at both gates. */
export const needsOwner = (task: Pick<Task, 'guards'>): boolean =>
  task.guards.some((guard) => OWNER_GUARDS.has(guard));

/**
 * Whether a member may send the work at the gate a task is at back: the policy in force there names
 * them, so whatever they decide would meet one of its requirements, their own request included.
 */
export const canRequestChanges = (
  task: Pick<Task, 'stage' | 'lane' | 'approvalPlans' | 'guards' | 'requesterId' | 'userVisible'>,
  project: { readonly config: ProjectConfig; readonly members: readonly Member[] },
  member: Member
): boolean => {
  if (!isGate(task.stage)) return false;
  const gate = task.stage;
  const eligibility = {
    ...policyContext(project.config, task, gate, { members: project.members, subject: '' }),
    selfApproval: true
  };
  return applicableRequirements(effectivePolicy(project.config, task, gate), task.userVisible).some(
    (requirement) => eligibleMembers(requirement, eligibility).some(({ id }) => id === member.id)
  );
};

/**
 * Whether a result may skip people's verification: only in a green lane that opts in, only when a
 * merge does not deploy to production, and only when the chooser saw no reason for anyone to look.
 * The chooser adding any approval, or asking for more than a glance, keeps the human gate.
 */
export const canAutoVerify = (
  config: ProjectConfig,
  task: Pick<Task, 'lane' | 'approvalPlans' | 'guards'>
): boolean => {
  const plan = task.approvalPlans.verifying;
  return (
    task.guards.length === 0 &&
    task.lane === 'green' &&
    config.lanes.green.autoVerify &&
    config.release.onMerge !== 'production' &&
    plan !== undefined &&
    plan.extra.length === 0 &&
    plan.depth === 'glance'
  );
};
