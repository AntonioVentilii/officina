import { CHECK_OUTCOMES, CHECK_OUTCOME_LABELS, type Blocked } from '@officina/core';
import type { TaskEventRow } from '@officina/db';
import { actorLabel, viaView } from './actor-view';
import type { ConfidentialView } from './confidential';
import { questionFor } from './question-view';
import { seesTechnical, viewerMember, type BoardViewer } from './viewer';

/**
 * What contributors and watchers read of each event's payload: what the timeline says about the
 * decision, never the technical detail around it (reviewer notes quoting the code, changed paths,
 * check output, GitHub error text). An event type missing here shows no payload at all.
 */
const PUBLIC_FIELDS: Readonly<Record<string, readonly string[]>> = {
  created: ['title'],
  stage_changed: ['from', 'to'],
  lane_changed: ['from', 'to'],
  spec_versioned: ['version'],
  user_visible_changed: ['userVisible'],
  guards_changed: ['guards'],
  approval_recorded: ['gate', 'satisfied', 'memberId'],
  approval_proposed: ['gate'],
  approval_proposal_discarded: ['gate'],
  approval_planned: ['gate'],
  changes_requested: ['stage', 'note'],
  pushed: ['headSha', 'diffLines'],
  build_unchanged: ['headSha'],
  review_recorded: ['reviewer', 'verdict', 'by'],
  guardrail_tripped: ['guardrail'],
  blocked: ['blocked'],
  unblocked: ['answer'],
  diff_allowed: ['lines', 'lane', 'memberId'],
  split_asked: [],
  split_approved: ['version'],
  subtasks_opened: ['subtasks'],
  kept_whole: [],
  closed: ['stage', 'reason'],
  pull_request_closed: ['pullRequest'],
  pull_request_linked: ['pullRequest'],
  pull_request_merged_early: ['pullRequest', 'by', 'at', 'stage'],
  spec_status_set: ['status'],
  github_approved: ['login', 'merge'],
  github_auto_merge: ['merge'],
  github_auto_merge_failed: [],
  github_auto_merge_cancelled: [],
  github_approval_failed: ['login'],
  github_copilot_review_requested: ['pullRequest', 'login', 'outcome'],
  github_copilot_review_failed: ['pullRequest', 'login'],
  awaiting_merge: ['pullRequest'],
  merge_held: ['pullRequest'],
  head_carried: ['headSha'],
  github_review_held: ['by'],
  github_review_handled: ['by', 'outcome'],
  checklist_posted: ['pullRequest'],
  checklist_checked: ['item', 'outcome', 'channel'],
  links_changed: ['parent', 'after'],
  question_handed: ['from', 'memberId'],
  subtasks_merged: ['subtasks']
};

const payloadFor = (
  viewer: BoardViewer,
  type: string,
  payload: Record<string, unknown>
): Record<string, unknown> => {
  if (seesTechnical(viewer)) return payload;
  const visible = Object.fromEntries(
    (PUBLIC_FIELDS[type] ?? [])
      .filter((field) => field in payload)
      .map((field) => [field, payload[field]])
  );
  if (type === 'blocked' && visible.blocked) {
    const blocked = visible.blocked as Blocked;
    visible.blocked = {
      askedOf: blocked.askedOf,
      question: questionFor(viewerMember(viewer), blocked)
    };
  }
  return visible;
};

/** An event's payload with the name of the member it names, so the timeline can say who. */
const withMemberName = (
  payload: Record<string, unknown>,
  names: ReadonlyMap<string, string>
): Record<string, unknown> =>
  typeof payload.memberId === 'string' && names.has(payload.memberId)
    ? { ...payload, memberName: names.get(payload.memberId) }
    : payload;

/** A check's event with its outcome in words, as the checklist words it. */
const withOutcomeLabel = (
  type: string,
  payload: Record<string, unknown>
): Record<string, unknown> => {
  if (type !== 'checklist_checked') return payload;
  const outcome = CHECK_OUTCOMES.find((value) => value === payload.outcome);
  return outcome ? { ...payload, outcomeLabel: CHECK_OUTCOME_LABELS[outcome] } : payload;
};

/** One event of the timeline, with who did it and what this viewer may read of its payload. */
export const eventView = (
  event: TaskEventRow,
  viewer: BoardViewer,
  shown: ConfidentialView,
  names: ReadonlyMap<string, string>
) => ({
  id: event.id,
  type: event.type,
  actor: actorLabel(event.actor, names),
  actorKind: event.actor.kind,
  actorRole: event.actor.kind === 'agent' ? event.actor.role : null,
  via: viaView(event.actor),
  payload: shown.payload(
    withOutcomeLabel(
      event.type,
      withMemberName(payloadFor(viewer, event.type, event.payload), names)
    )
  ),
  at: event.createdAt
});
