import type { StoreError } from '@officina/db';

/** A refused task command, with the HTTP status the API answers it with. */
export class TaskCommandError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}

export const ERROR_TEXT: Record<StoreError, string> = {
  terminal: 'the task is closed',
  wrong_stage: 'the task is not at a stage where that is possible',
  not_allowed: 'you do not have the role needed for that',
  agents_cannot_approve: 'agents cannot approve',
  blocked: 'the task is waiting for an answer first (use task answer)',
  paused: 'the task is paused',
  awaiting_onboarding: 'the project waits for its agent docs to be merged first',
  awaiting_tasks: 'the task waits for other tasks to be merged first; task show says which',
  split_proposed: 'its spec proposes a split into sub-tasks, which is not approved as a spec',
  already_blocked: 'the task already has an open question',
  not_blocked: 'the task has no open question',
  already_paused: 'the task is already paused',
  not_paused: 'the task is not paused',
  no_lane: 'the task has no lane yet',
  no_head: 'nothing has been built yet',
  wip_limit: 'the lane is at its limit of concurrent work',
  agents_cannot_build_lane: 'agents may not build in this lane',
  needs_developer: 'a person with the technical role builds this one; claim it',
  not_planned: 'the approval chooser has not yet decided who approves this; try again shortly',
  stale_head: 'that review is about an earlier version of the change',
  not_found: 'task not found',
  conflict: 'the task changed meanwhile; look at it again and retry',
  invalid_config: "the project's config is invalid",
  confirm_on_board:
    'an approval through a connected app is only a proposal; confirm it on the board',
  no_proposal: 'no approval proposed for you is waiting on this task',
  merged_early:
    'its pull request was already merged on GitHub; close the task as done or cancel it',
  not_answerer:
    'that member cannot take the question: they must be able to answer questions and read the task'
};

/** What a refusal answers when it is not a conflict with where the task is now. */
const ERROR_STATUS: ReadonlyMap<string, number> = new Map<StoreError, number>([
  ['not_allowed', 403],
  ['agents_cannot_approve', 403],
  ['not_found', 404]
]);

/** The HTTP status of a refusal by its name: a conflict, unless `ERROR_STATUS` says otherwise. */
export const refusalStatus = (error: string): number => ERROR_STATUS.get(error) ?? 409;

/** A command the task did not take, in words and with its status. */
export const refusedCommand = (error: StoreError): TaskCommandError =>
  new TaskCommandError(ERROR_TEXT[error], refusalStatus(error));
