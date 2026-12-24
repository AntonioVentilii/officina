import type { ApproverRole } from '../roles';

/** How closely people should check: a read, a hands-on test, or a test on a real device. */
export const CHECK_DEPTHS = ['glance', 'test', 'device'] as const;
export type CheckDepth = (typeof CHECK_DEPTHS)[number];

/**
 * Who merges a verified result: a person on GitHub, or GitHub's auto-merge once the branch rules
 * pass. The chooser decides per result; `auto` only takes effect when the project allows it.
 */
export const MERGE_MODES = ['person', 'auto'] as const;
export type MergeMode = (typeof MERGE_MODES)[number];

/**
 * Who builds an approved spec: the build agent, or a person with the technical role who claims it,
 * when the work is too big or too risky for agents. The chooser decides at spec review.
 */
export const BUILD_MODES = ['agent', 'person'] as const;
export type BuildMode = (typeof BUILD_MODES)[number];

/** An approval the chooser adds to a gate on top of the lane policy. It can only add, never remove. */
export type ExtraRequirement = { readonly domain: string } | { readonly role: ApproverRole };

export interface ApprovalPlan {
  /** What the plan was made for: `spec:<version>` or `sha:<head commit>`. */
  readonly subject: string;
  readonly depth: CheckDepth;
  readonly rationale: string;
  readonly extra: readonly { readonly requirement: ExtraRequirement; readonly reason: string }[];
  /** People the chooser asks to verify; a request, not a requirement. */
  readonly verifiers: readonly { readonly memberId: string; readonly reason: string }[];
  /** Absent in plans made before the chooser decided it, which means `person`. */
  readonly merge?: MergeMode;
  /** At spec review: who builds it. Absent means the build agent. */
  readonly build?: BuildMode;
  /** Why a person must build it, for the people asked. */
  readonly buildReason?: string;
}

export type PlanInput = Omit<ApprovalPlan, 'subject'>;
