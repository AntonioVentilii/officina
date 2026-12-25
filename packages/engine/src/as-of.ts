import type { Lane, Task } from '@officina/core';
import { domainEventOf, type RunRow, type TaskEventRow } from '@officina/db';

/**
 * A task's history as it stood at one moment, read back from what it records, for a trial that
 * replays a past run on what that run saw. Without a moment, everything recorded so far.
 */
export const upTo = <T extends { readonly createdAt: Date }>(
  rows: readonly T[],
  asOf?: Date
): readonly T[] => (asOf ? rows.filter((row) => row.createdAt <= asOf) : rows);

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
  pullRequest: null,
  pushedPaths: [],
  interviewQuestions: 0
};

/** The pull request a `pull_request_linked` row links, an engine event outside the domain events. */
const linkedPullRequest = (row: TaskEventRow): number | null =>
  row.type === 'pull_request_linked' && typeof row.payload.pullRequest === 'number'
    ? row.payload.pullRequest
    : null;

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
    case 'pushed':
      return { ...task, headSha: event.headSha, pushedPaths: event.changedPaths };
    case 'pull_request_closed':
      return { ...task, headSha: null, pullRequest: null };
    case 'blocked':
      return row.actor.kind === 'agent' && row.actor.role === 'interviewer'
        ? { ...task, interviewQuestions: task.interviewQuestions + 1 }
        : task;
    default:
      return task;
  }
};

/** The task's row as its events left it by `asOf`. */
export const taskAsOf = (events: readonly TaskEventRow[], asOf: Date): TaskAsOf =>
  upTo(events, asOf).reduce(applyEvent, NEW_TASK);
