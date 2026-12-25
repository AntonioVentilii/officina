import type { CatalogPages } from '../catalogs';
import type { ModelTier } from '../model-tiers';
import type { Role } from '../roles';
import type { ReviewVerdict } from './agent-roles';
import type { PlanInput } from './approval-plan';
import type { Blocked } from './blocked';
import type { Assignee } from './task';

/** What the real diff of a pushed head says, read from GitHub, never from an agent. */
export interface PushedHead {
  readonly headSha: string;
  readonly changedPaths: readonly string[];
  /** Files the branch adds (new, copied, or renamed to a new path), for the catalog check. */
  readonly addedPaths: readonly string[];
  /** The catalog pages the added files fall under, as pushed, for the catalog check. */
  readonly catalogPages: CatalogPages;
  readonly diffLines: number;
}

/** Where feedback left on GitHub came from: a review, or a comment on the pull request. */
export type GitHubFeedbackSource = { readonly reviewId: number } | { readonly commentId: number };

export type Command =
  | { readonly type: 'submit_request' }
  | { readonly type: 'accept' }
  | { readonly type: 'decline'; readonly reason: string }
  | {
      readonly type: 'post_spec';
      readonly predictedPaths: readonly string[];
      readonly userVisible: boolean;
      /** The spec proposes sub-tasks instead of one change; the paths are all of theirs. */
      readonly split?: boolean;
    }
  | { readonly type: 'approve' }
  /**
   * A connected app asks to approve for the member: it is recorded as a proposal, and only the
   * member's own approval on the board makes it count.
   */
  | { readonly type: 'propose_approval' }
  /** The member withdraws an approval a connected app proposed for them. */
  | { readonly type: 'discard_proposal' }
  | { readonly type: 'request_changes'; readonly note: string }
  /** A proposed split, sent back for one spec: the request is built as one task. */
  | { readonly type: 'keep_whole' }
  | {
      readonly type: 'dispatch';
      readonly assignee: Assignee;
      readonly openInLane: number;
    }
  | { readonly type: 'claim' }
  | { readonly type: 'release' }
  /** The task's agent runs spent the per-task budget since a maintainer last let them go on. */
  | { readonly type: 'hold_for_spend'; readonly spentCents: number; readonly limitCents: number }
  | ({ readonly type: 'push' } & PushedHead)
  /** The builder answered a GitHub review and found nothing to change, so the head stays. */
  | { readonly type: 'unchanged'; readonly note: string }
  | { readonly type: 'review'; readonly verdict: ReviewVerdict; readonly notes: string }
  | { readonly type: 'plan_approval'; readonly userVisible: boolean; readonly plan: PlanInput }
  | { readonly type: 'choose'; readonly userVisible: boolean; readonly plan: PlanInput }
  /** The task's pull request merged on GitHub, by `by` at `at` as GitHub reported them. */
  | {
      readonly type: 'merged';
      readonly pullRequest: number;
      readonly by: string | null;
      readonly at: string | null;
    }
  /** A person closes as done a task whose pull request merged before it reached `merging`. */
  | { readonly type: 'close_merged'; readonly reason: string }
  /** A check or a commit status failed on `headSha`, the task's head in its own terms. */
  | { readonly type: 'ci_failed'; readonly headSha: string; readonly details: string }
  /** The task's pull request was closed on GitHub without being merged. */
  | { readonly type: 'pull_request_closed'; readonly pullRequest: number }
  | {
      readonly type: 'github_review';
      readonly headSha: string;
      readonly by: string;
      readonly source: GitHubFeedbackSource;
      readonly notes: string;
      /** A bot review or comment that left nothing on the code, only its verdict and overview. */
      readonly overviewOnly: boolean;
    }
  /**
   * The task branch moved on GitHub to a head Officina did not push: a review bot's fix, a person's
   * commit, an update from the default branch. The new head is taken in like a build round's push.
   */
  | ({ readonly type: 'outside_push' } & PushedHead)
  | {
      readonly type: 'block';
      readonly question: string;
      readonly askedOf: Blocked['askedOf'];
      readonly handoff?: Blocked['handoff'];
      readonly options?: Blocked['options'];
    }
  /**
   * Officina asks something that cannot wait for the answer to a question the task already holds:
   * the two become one question, asked of whichever role ranks higher, so whoever answers it has
   * read both. On a task with no question it asks like `block`.
   */
  | {
      readonly type: 'add_question';
      readonly question: string;
      readonly askedOf: { readonly role: Role };
    }
  /**
   * `option` is the letter of the option picked from the question, when one was: the size check's
   * own option grants its allowance as well as answering.
   */
  | { readonly type: 'answer'; readonly text: string; readonly option?: string }
  /** A person's words on the task after its request, a comment: they guard it as the request's would. */
  | { readonly type: 'guard_words'; readonly text: string }
  | { readonly type: 'pause' }
  | { readonly type: 'resume' }
  | { readonly type: 'cancel'; readonly reason: string }
  /** A maintainer forces the tier every agent step on the task runs on; `null` gives it back to the rule. */
  | { readonly type: 'force_model'; readonly tier: ModelTier | null }
  /** An owner hands the task's waiting question to one member of the project. */
  | { readonly type: 'hand_question'; readonly memberId: string }
  /** Every sub-task of the task is closed and these merged: the parent closes with them. */
  | { readonly type: 'close_parent'; readonly subtasks: readonly number[] };

/** The commands that read `DecideContext.proposals`, the only ones the store loads them for. */
export const READS_PROPOSALS: ReadonlySet<Command['type']> = new Set([
  'propose_approval',
  'discard_proposal'
]);
