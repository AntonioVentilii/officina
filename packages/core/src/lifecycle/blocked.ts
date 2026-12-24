import type { HandoffNeed } from '../handoff-needs';
import type { Lane } from '../lanes';
import type { QuestionOption } from '../questions';
import type { Role } from '../roles';

/**
 * Whom a question is asked of: a member by name, everyone with a role or above, or the members who
 * hold an approval domain (a contributor or above).
 */
export type QuestionTarget =
  { readonly memberId: string } | { readonly role: Role } | { readonly domain: string };

/** The needs of a handoff that go to one target, and who answered them once someone has. */
export interface HandoffPart {
  readonly askedOf: QuestionTarget;
  readonly needs: readonly HandoffNeed[];
  readonly answeredBy?: string;
}

/** What the size check's question offers to allow, and the option that allows it. */
export interface AllowanceOffer {
  readonly lines: number;
  readonly lane: Lane;
  readonly option: string;
  /** The head the check held, which allowing its size takes in; absent on older questions. */
  readonly headSha?: string;
}

export interface Blocked {
  readonly question: string;
  /** One target, or any of several when a handoff's parts go to different people. */
  readonly askedOf: QuestionTarget | { readonly anyOf: readonly QuestionTarget[] };
  /**
   * Set when agents cannot go on without something only a person can provide or decide. Needs that
   * go to different people are split into `parts`, each answered by its own people.
   */
  readonly handoff?: {
    readonly needs: readonly HandoffNeed[];
    readonly parts?: readonly HandoffPart[];
  };
  /** Choices offered by the agent that asks, or by the size check, each with an optional preview; people may still answer freely. */
  readonly options?: readonly QuestionOption[];
  /** Set on the size check's question: the size its own option allows for this task. */
  readonly allowance?: AllowanceOffer;
  /** Set on the size check's question: its own option that sends the task back for a split. */
  readonly split?: { readonly option: string };
}
