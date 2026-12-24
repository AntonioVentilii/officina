export const STAGES = [
  'request',
  'triage',
  'speccing',
  'spec_review',
  'ready',
  'building',
  'reviewing',
  'choosing',
  'verifying',
  'merging',
  'done',
  'declined',
  'cancelled'
] as const;
export type Stage = (typeof STAGES)[number];

export const TERMINAL_STAGES: ReadonlySet<Stage> = new Set(['done', 'declined', 'cancelled']);

/** Whether a task is on hold now: one closed while it was paused keeps the mark, and waits for no one. */
export const isOnHold = (task: { readonly stage: Stage; readonly paused: boolean }): boolean =>
  task.paused && !TERMINAL_STAGES.has(task.stage);

/**
 * Stages where the pull request holds a head Officina took in, so feedback on it (a review, a
 * failed check, a push from outside) can still change the outcome.
 */
export const GITHUB_REVIEWABLE: ReadonlySet<Stage> = new Set([
  'reviewing',
  'choosing',
  'verifying',
  'merging'
]);

/** Stages where the task's pull request may exist: from the first push until it is merged. */
export const WITH_PULL_REQUEST: ReadonlySet<Stage> = new Set(['building', ...GITHUB_REVIEWABLE]);
