export const AGENT_ROLES = [
  'interviewer',
  'spec',
  'builder',
  'reviewer_spec',
  'reviewer_correctness',
  'chooser',
  'learner',
  'onboarder'
] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/**
 * A request people made, or the task that writes a project's agent docs. A project with an open
 * onboarding task gets no other build dispatched until it is done.
 */
export const TASK_KINDS = ['request', 'onboarding'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** The agent roles that change files on a task branch, one per kind of task. */
export const BUILD_ROLES = ['builder', 'onboarder'] as const;
export type BuildRole = (typeof BUILD_ROLES)[number];

export const isBuildRole = (role: string): role is BuildRole =>
  (BUILD_ROLES as readonly string[]).includes(role);

export const buildRoleFor = (kind: TaskKind): BuildRole =>
  kind === 'onboarding' ? 'onboarder' : 'builder';

/**
 * Every one of these must approve the same head commit before a task leaves review, one at a time
 * in this order: the cheap check that the work does what the spec asks runs first, so the costly
 * correctness review is paid for only on work that does.
 */
export const REVIEWER_ROLES = ['reviewer_spec', 'reviewer_correctness'] as const;
export type ReviewerRole = (typeof REVIEWER_ROLES)[number];

export const isReviewerRole = (role: string): role is ReviewerRole =>
  (REVIEWER_ROLES as readonly string[]).includes(role);
export type ReviewVerdict = 'approve' | 'changes';

/**
 * The agent reviewer at work on the head under review: the first without a verdict, once every
 * one before it approved. `null` when all approved, or when one asked for changes.
 */
export const reviewerAtWork = (
  reviews: Readonly<Partial<Record<ReviewerRole | 'github', ReviewVerdict>>>
): ReviewerRole | null => {
  for (const role of REVIEWER_ROLES) {
    if (reviews[role] === undefined) return role;
    if (reviews[role] !== 'approve') return null;
  }
  return null;
};
