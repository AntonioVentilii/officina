import { isGate, type Gate } from '../config';
import type { Approval } from '../policies';
import type { ConnectedApp } from './actors';
import { gateSubject } from './gates';
import type { Task } from './task';

/** An approval proposed for a member at one gate's subject, waiting for them on the board. */
export interface ProposedApproval {
  readonly gate: Gate;
  readonly subject: string;
  readonly memberId: string;
}

/** A proposal still waiting, with the app that made it. */
export interface ApprovalProposal extends ProposedApproval {
  readonly via: ConnectedApp;
}

/** One entry of a task's proposals history, oldest first, as the store reads it from the events. */
export type ProposalEntry =
  | ({ readonly type: 'approval_proposed'; readonly via: ConnectedApp } & ProposedApproval)
  | ({ readonly type: 'approval_proposal_discarded' } & ProposedApproval);

/** Whether a member's approval of this subject is among those recorded. */
export const hasApproved = (
  approvals: readonly Approval[],
  { memberId, subject }: Approval
): boolean =>
  approvals.some((approval) => approval.memberId === memberId && approval.subject === subject);

export const sameProposal = (a: ProposedApproval, b: ProposedApproval) =>
  a.memberId === b.memberId && a.gate === b.gate && a.subject === b.subject;

/**
 * The proposals still waiting: proposed for what the task's gate approves now, and since then
 * neither discarded nor met by the member's own approval of that subject. A new spec version or
 * head leaves an older proposal behind, so nobody confirms what they did not see.
 */
export const openProposals = (
  task: Pick<Task, 'stage' | 'specVersion' | 'headSha'>,
  history: readonly ProposalEntry[],
  approvals: readonly Approval[]
): ApprovalProposal[] => {
  if (!isGate(task.stage)) return [];
  const subject = gateSubject(task, task.stage);
  let open: ApprovalProposal[] = [];
  for (const entry of history) {
    open = open.filter((proposal) => !sameProposal(proposal, entry));
    if (entry.type === 'approval_proposed') {
      const { gate, subject: proposed, memberId, via } = entry;
      open.push({ gate, subject: proposed, memberId, via });
    }
  }
  return open.filter(
    (proposal) =>
      proposal.gate === task.stage &&
      proposal.subject === subject &&
      !hasApproved(approvals, proposal)
  );
};
