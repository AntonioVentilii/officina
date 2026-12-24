import type { DomainEvent, Lane, Task } from '@officina/core';
import { domainEventOf, type RunRow, type TaskEventRow } from '@officina/db';

/**
 * A task's history as it stood at one moment, read back from what it records, for a trial that
 * replays a past run on what that run saw. Without a moment, everything recorded so far.
 */
export const upTo = <T extends { readonly createdAt: Date }>(
  rows: readonly T[],
  asOf?: Date
): T[] => (asOf ? rows.filter((row) => row.createdAt <= asOf) : [...rows]);

/** The runs as they stood: one that had not finished yet shows as running, its cost not known. */
export const runsAsOf = (runs: readonly RunRow[], asOf?: Date): RunRow[] =>
  upTo(runs, asOf).map((run) =>
    asOf && run.finishedAt !== null && run.finishedAt > asOf
      ? { ...run, status: 'running', finishedAt: null, costCents: null }
      : run
  );

/** What the task's own row said at a moment that a brief reads, rebuilt from its events. */
export interface TaskAsOf {
  readonly lane: Lane | null;
  readonly userVisible: boolean;
  readonly approvalPlans: Task['approvalPlans'];
  /** The head Officina had taken in; `null` before a push, or once its pull request closed. */
  readonly headSha: string | null;
  /** The head of the latest push, which a guardrail may have held; the paths below are its own. */
  readonly pushedHead: string | null;
  /** The pull request linked then; `null` before one was linked or recorded, or once it closed. */
  readonly pullRequest: number | null;
  /** The paths the latest push changed, as `latestPushedPaths` reads them now. */
  readonly pushedPaths: readonly string[];
  /** The questions the interviewer had asked, as `countInterviewQuestions` counts them now. */
  readonly interviewQuestions: number;
}

const NEW_TASK: TaskAsOf = {
  lane: null,
  userVisible: false,
  approvalPlans: {},
  headSha: null,
  pushedHead: null,
  pullRequest: null,
  pushedPaths: [],
  interviewQuestions: 0
};

/** The pull request a `pull_request_linked` row links, an engine event outside the domain events. */
const linkedPullRequest = (row: TaskEventRow): number | null =>
  row.type === 'pull_request_linked' && typeof row.payload.pullRequest === 'number'
    ? row.payload.pullRequest
    : null;

/**
 * What an event does to the task's head. A push becomes it only when it goes to review, at once or
 * once its size is allowed, or back to its builder for the catalog; any other guardrail holds it out.
 */
const applyHeadEvent = (task: TaskAsOf, event: DomainEvent): TaskAsOf => {
  switch (event.type) {
    case 'pushed':
      return { ...task, pushedHead: event.headSha, pushedPaths: event.changedPaths };
    case 'build_unchanged':
      return { ...task, pushedHead: event.headSha };
    case 'stage_changed':
      return event.to === 'reviewing' ? { ...task, headSha: task.pushedHead } : task;
    case 'guardrail_tripped':
      return event.guardrail === 'unlisted_files' ? { ...task, headSha: task.pushedHead } : task;
    case 'pull_request_closed':
      return { ...task, headSha: null, pullRequest: null };
    default:
      return task;
  }
};

const applyEvent = (task: TaskAsOf, row: TaskEventRow): TaskAsOf => {
  const linked = linkedPullRequest(row);
  if (linked !== null) return { ...task, pullRequest: linked };
  const event = domainEventOf(row);
  switch (event.type) {
    case 'lane_changed':
      return { ...task, lane: event.to };
    case 'user_visible_changed':
      return { ...task, userVisible: event.userVisible };
    case 'approval_planned':
      return { ...task, approvalPlans: { ...task.approvalPlans, [event.gate]: event.plan } };
    case 'blocked':
      return row.actor.kind === 'agent' && row.actor.role === 'interviewer'
        ? { ...task, interviewQuestions: task.interviewQuestions + 1 }
        : task;
    default:
      return applyHeadEvent(task, event);
  }
};

/** The task's row as its events left it by `asOf`. */
export const taskAsOf = (events: readonly TaskEventRow[], asOf: Date): TaskAsOf =>
  upTo(events, asOf).reduce(applyEvent, NEW_TASK);
