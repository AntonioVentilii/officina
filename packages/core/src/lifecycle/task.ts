import type { Gate } from '../config';
import type { Guard } from '../guards';
import type { Lane } from '../lanes';
import type { ModelTier } from '../model-tiers';
import type { BuildRole, ReviewVerdict, ReviewerRole, TaskKind } from './agent-roles';
import type { ApprovalPlan } from './approval-plan';
import type { Blocked } from './blocked';
import type { MergedEarly } from './merged-early';
import type { Stage } from './stages';

export type Assignee =
  | { readonly kind: 'member'; readonly memberId: string }
  | { readonly kind: 'agent'; readonly role: BuildRole };

/**
 * More lines than its lane allows, granted for one task by a person who looked at it. It holds only
 * in the lane it was granted in: a task that turns stricter is someone else's to allow again.
 */
export interface DiffAllowance {
  readonly lines: number;
  readonly lane: Lane;
  readonly memberId: string;
}

export interface Task {
  readonly id: string;
  readonly kind: TaskKind;
  readonly requesterId: string;
  readonly stage: Stage;
  readonly lane: Lane | null;
  readonly specVersion: number;
  readonly headSha: string | null;
  readonly userVisible: boolean;
  readonly assignee: Assignee | null;
  readonly blocked: Blocked | null;
  readonly paused: boolean;
  /**
   * Times work went back to building. It starts over once the rounds run out, when the pull request
   * is closed and when Split is picked; a new dispatch keeps it.
   */
  readonly fixRounds: number;
  /**
   * The verdicts on the head under review so far: each agent reviewer's, and `github` once a review
   * left on the pull request asked for changes while they still ran.
   */
  readonly reviews: Readonly<Partial<Record<ReviewerRole | 'github', ReviewVerdict>>>;
  /** The approval chooser's decision for each human gate. */
  readonly approvalPlans: Readonly<Partial<Record<Gate, ApprovalPlan>>>;
  /** What the task touches that no agent may handle alone (`GUARDS`); set by rule, only grows. */
  readonly guards: readonly Guard[];
  /** More lines than its lane allows, granted for this task alone; `null` when none was. */
  readonly diffAllowance: DiffAllowance | null;
  /** Set once, when its pull request merged on GitHub before the task reached `merging`. */
  readonly mergedEarly: MergedEarly | null;
  /**
   * Its current spec version proposes a split into sub-tasks instead of one spec: it is never
   * planned, approved or built as a spec, and people decide on the split instead.
   */
  readonly splitProposed: boolean;
  /**
   * The tier a maintainer forced for every agent step on the task, over the engine's rule; `null`
   * when the rule picks.
   */
  readonly forcedModel: ModelTier | null;
}
