import type { CatalogPages } from './catalogs';
import { reviewNotes, type AgentOutput } from './contracts';
import { handoffCommand } from './handoffs';
import type { ReviewerRole } from './lifecycle/agent-roles';
import type { Blocked } from './lifecycle/blocked';
import type { Command } from './lifecycle/commands';
import type { Task } from './lifecycle/task';
import { postSpecCommand } from './split';

/** Facts the engine establishes itself after a builder reports a push, read from GitHub. */
export interface PushFacts {
  readonly headSha: string;
  /** The files the head holds first, then those it no longer does. */
  readonly changedPaths: readonly string[];
  /** Files the branch adds (new, copied, or renamed to a new path), for the catalog check. */
  readonly addedPaths: readonly string[];
  readonly diffLines: number;
}

const blockCommand = (
  task: Task,
  question: string,
  askedOf: Extract<AgentOutput<'builder'>, { outcome: 'blocked' }>['askedOf'],
  options?: Blocked['options']
): Command => {
  const target: Blocked['askedOf'] =
    askedOf === 'requester' ? { memberId: task.requesterId } : { role: askedOf };
  return { type: 'block', question, askedOf: target, ...(options ? { options } : {}) };
};

export type RoleOutput =
  | { readonly role: 'interviewer'; readonly output: AgentOutput<'interviewer'> }
  | { readonly role: 'spec'; readonly output: AgentOutput<'spec'> }
  | {
      readonly role: 'builder';
      readonly output: AgentOutput<'builder'>;
      /** The push facts plus the catalog pages the engine read at the pushed head. */
      readonly facts?: PushFacts & { readonly catalogPages: CatalogPages };
    }
  | {
      readonly role: 'onboarder';
      readonly output: AgentOutput<'onboarder'>;
      /** The push facts plus the catalog pages the engine read at the pushed head. */
      readonly facts?: PushFacts & { readonly catalogPages: CatalogPages };
    }
  | {
      readonly role: ReviewerRole;
      readonly output: AgentOutput<'reviewer_spec'>;
    }
  | { readonly role: 'chooser'; readonly output: AgentOutput<'chooser'> };

export type CommandResult =
  | { readonly ok: true; readonly command: Command }
  | { readonly ok: false; readonly error: 'missing_push_facts' };

const interviewerCommand = (task: Task, output: AgentOutput<'interviewer'>): Command => {
  if (output.outcome === 'question')
    return blockCommand(task, output.question, 'requester', output.options);
  return output.outcome === 'needs_person' ? handoffCommand(output) : { type: 'submit_request' };
};

const specCommand = (task: Task, output: AgentOutput<'spec'>): Command => {
  if (output.outcome === 'blocked')
    return blockCommand(task, output.question, output.askedOf, output.options);
  return output.outcome === 'needs_person' ? handoffCommand(output) : postSpecCommand(output);
};

const buildCommand = (
  task: Task,
  { output, facts }: Extract<RoleOutput, { role: 'builder' | 'onboarder' }>
): CommandResult => {
  switch (output.outcome) {
    case 'blocked':
      return { ok: true, command: blockCommand(task, output.question, output.askedOf) };
    case 'needs_person':
      return { ok: true, command: handoffCommand(output) };
    case 'failed':
      return {
        ok: true,
        command: blockCommand(task, `The build failed: ${output.why}`, 'maintainer')
      };
    case 'unchanged':
      return { ok: true, command: { type: 'unchanged', note: output.why } };
    case 'pushed':
      if (facts === undefined) return { ok: false, error: 'missing_push_facts' };
      return { ok: true, command: { type: 'push', ...facts } };
  }
};

const reviewCommand = (output: AgentOutput<ReviewerRole>): Command =>
  output.outcome === 'approve'
    ? { type: 'review', verdict: 'approve', notes: output.summary }
    : { type: 'review', verdict: 'changes', notes: reviewNotes(output.items) };

const chooserCommand = (
  task: Task,
  { approval, userVisible }: AgentOutput<'chooser'>
): Command => ({
  type: task.stage === 'spec_review' ? 'plan_approval' : 'choose',
  userVisible,
  plan: {
    depth: approval.depth,
    rationale: approval.rationale,
    extra: approval.extraApprovals.map(({ reason, ...requirement }) => ({ requirement, reason })),
    verifiers: approval.verifiers,
    merge: approval.merge,
    ...(task.stage === 'spec_review' && approval.build === 'person'
      ? {
          build: approval.build,
          ...(approval.buildReason ? { buildReason: approval.buildReason } : {})
        }
      : {})
  }
});

/** Translates a validated agent output into the lifecycle command the engine applies for it. */
export const commandForOutput = (task: Task, result: RoleOutput): CommandResult => {
  switch (result.role) {
    case 'interviewer':
      return { ok: true, command: interviewerCommand(task, result.output) };
    case 'spec':
      return { ok: true, command: specCommand(task, result.output) };
    case 'builder':
    case 'onboarder':
      return buildCommand(task, result);
    case 'reviewer_spec':
    case 'reviewer_correctness':
      return { ok: true, command: reviewCommand(result.output) };
    case 'chooser':
      return { ok: true, command: chooserCommand(task, result.output) };
  }
};
