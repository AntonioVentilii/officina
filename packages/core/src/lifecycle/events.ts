import type { Gate } from '../config';
import type { Requirement } from '../config-schema';
import type { Guard } from '../guards';
import type { HandoffNeed } from '../handoff-needs';
import type { Lane } from '../lanes';
import type { ModelTier } from '../model-tiers';
import type { ReviewVerdict, ReviewerRole } from './agent-roles';
import type { ApprovalPlan, ExtraRequirement } from './approval-plan';
import type { Blocked } from './blocked';
import type { MergedEarly } from './merged-early';
import type { ProposedApproval } from './proposals';
import type { Stage } from './stages';
import type { Assignee, DiffAllowance } from './task';

/** `unlisted_files` sends the work back to its builder; the others hold it for a person. */
export type Guardrail =
  | 'red_paths'
  | 'secret_files'
  | 'outside_agent_docs'
  | 'diff_too_large'
  | 'unlisted_files'
  | 'fix_rounds_exhausted'
  | 'spend_limit';

export type DomainEvent =
  | { readonly type: 'stage_changed'; readonly from: Stage; readonly to: Stage }
  | { readonly type: 'lane_changed'; readonly from: Lane | null; readonly to: Lane }
  | { readonly type: 'spec_versioned'; readonly version: number }
  | { readonly type: 'user_visible_changed'; readonly userVisible: boolean }
  | { readonly type: 'guards_changed'; readonly guards: readonly Guard[] }
  | {
      readonly type: 'approval_recorded';
      readonly gate: Gate;
      readonly subject: string;
      readonly memberId: string;
      readonly satisfied: boolean;
      readonly pending: readonly Requirement[];
      readonly waived: readonly Requirement[];
    }
  | ({ readonly type: 'approval_proposed' } & ProposedApproval)
  | ({ readonly type: 'approval_proposal_discarded' } & ProposedApproval)
  | { readonly type: 'changes_requested'; readonly stage: Stage; readonly note: string }
  | { readonly type: 'assigned'; readonly assignee: Assignee | null }
  | {
      readonly type: 'pushed';
      readonly headSha: string;
      readonly changedPaths: readonly string[];
      readonly diffLines: number;
      /** Pushed on GitHub by someone other than the task's builder. */
      readonly outside?: true;
    }
  | { readonly type: 'build_unchanged'; readonly headSha: string; readonly note: string }
  | {
      readonly type: 'review_recorded';
      /** `github` is a review left on the pull request, such as Copilot's, sent back to the builder. */
      readonly reviewer: ReviewerRole | 'member' | 'github';
      readonly verdict: ReviewVerdict;
      readonly notes: string;
      readonly by?: string;
      readonly githubReviewId?: number;
      readonly githubCommentId?: number;
      readonly overviewOnly?: boolean;
    }
  | { readonly type: 'guardrail_tripped'; readonly guardrail: Guardrail; readonly details: string }
  | { readonly type: 'ci_failed'; readonly headSha: string; readonly details: string }
  | { readonly type: 'pull_request_closed'; readonly pullRequest: number }
  | ({ readonly type: 'pull_request_merged_early' } & MergedEarly)
  | { readonly type: 'blocked'; readonly blocked: Blocked }
  | { readonly type: 'unblocked'; readonly answer: string }
  | ({ readonly type: 'diff_allowed' } & DiffAllowance)
  /** A person picked the size check's Split: the next spec must be a proposed split. */
  | { readonly type: 'split_asked' }
  /** People approved the proposed split of this spec version; its sub-tasks open with it. */
  | { readonly type: 'split_approved'; readonly version: number }
  /** People sent a proposed split back to be specced as one task. */
  | { readonly type: 'kept_whole' }
  | { readonly type: 'paused' }
  | { readonly type: 'resumed' }
  | {
      readonly type: 'model_forced';
      readonly from: ModelTier | null;
      readonly to: ModelTier | null;
    }
  /** A member answered the `needs` of a handoff asked of them; its other parts still wait. */
  | {
      readonly type: 'question_part_answered';
      readonly needs: readonly HandoffNeed[];
      readonly memberId: string;
    }
  /** The waiting question, asked of `from`, now waits on the member `memberId`. */
  | {
      readonly type: 'question_handed';
      readonly from: Blocked['askedOf'];
      readonly memberId: string;
    }
  | {
      readonly type: 'closed';
      readonly stage: 'declined' | 'cancelled' | 'done';
      readonly reason: string;
    }
  /** A parent closed because its sub-tasks merged; `subtasks` are the merged ones' numbers. */
  | { readonly type: 'subtasks_merged'; readonly subtasks: readonly number[] }
  /** The result went to merge without a person's check; `subject` is the head it covers. */
  | { readonly type: 'auto_verified'; readonly subject: string }
  | {
      readonly type: 'approval_planned';
      readonly gate: Gate;
      readonly plan: ApprovalPlan;
      /** Requirements this plan added to the gate beyond earlier plans; the lane may ask for them too. */
      readonly added: readonly ExtraRequirement[];
    };
