import type { Sentences } from '#lib/event-sentences.ts';
import { STAGE_LABELS } from '#lib/stages.ts';
import type { Stage } from '#lib/types.ts';

const stage = (value: unknown) => STAGE_LABELS[value as Stage] ?? String(value);

const GATES: Readonly<Record<string, string>> = {
  spec_review: 'the spec',
  verifying: 'the result'
};
const gateName = (value: unknown) => GATES[String(value)] ?? String(value);

/**
 * The timeline's sentences for a task's way through its stages: the request, its plan and lane, the
 * approvals at each gate, and the questions and pauses that hold it.
 */
export const PLAN_SENTENCES: Sentences = {
  created: () => 'opened the request',
  stage_changed: (p) => `moved it to ${stage(p.to)}`,
  spec_versioned: (p) => `wrote spec version ${p.version}`,
  lane_changed: (p) =>
    p.from ? `moved it from the ${p.from} lane to ${p.to}` : `put it in the ${p.to} lane`,
  user_visible_changed: (p) =>
    p.userVisible ? 'marked it as a user-visible change' : 'marked it as not user-visible',
  approval_recorded: (p) =>
    `approved ${gateName(p.gate)}${p.satisfied ? '' : ', more approvals needed'}`,
  approval_proposed: (p) => `proposed approving ${gateName(p.gate)}, to confirm on the board`,
  approval_proposal_discarded: (p) => `discarded the approval proposed for ${gateName(p.gate)}`,
  changes_requested: () => 'asked for changes',
  blocked: () => 'asked a question',
  unblocked: (p) => (p.unanswered ? 'sent it on without an answer' : 'answered the question'),
  split_asked: () => 'sent it back to be split into smaller tasks',
  split_approved: (p) => `approved the split of spec version ${p.version}`,
  kept_whole: () => 'kept it as one task: the next plan is one spec',
  paused: () => 'paused it',
  resumed: () => 'resumed it',
  spec_status_set: (p) => `set the spec status to ${p.status}`
};
