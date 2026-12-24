import type { Actor } from './actors';
import { answer } from './answers';
import { approve, discardProposal, proposeApproval, requestChanges } from './approvals';
import { claim, dispatch, release } from './assignment';
import { cancel, closeParent } from './closing';
import type { Command } from './commands';
import { fail, type DecideContext, type Decision, type Handler } from './decision';
import { closeMerged, merged } from './merges';
import { choose, planApproval } from './planning';
import { ciFailed, pullRequestClosed } from './pull-requests';
import { outsidePush, push, unchanged } from './pushes';
import { addQuestion, block, guardWords, handQuestion, holdForSpend } from './questions';
import { accept, decline, submitRequest } from './requests';
import { githubReview, review } from './reviews';
import { keepWhole, postSpec } from './specs';
import { TERMINAL_STAGES } from './stages';
import { forceModel, pause, resume } from './steering';
import type { Task } from './task';

const ALLOWED_WHILE_HELD: ReadonlySet<Command['type']> = new Set([
  'submit_request',
  'merged',
  'close_merged',
  'answer',
  'guard_words',
  'resume',
  'cancel',
  'block',
  'add_question',
  'pause',
  // Choosing the model for the steps to come waits on no answer.
  'force_model',
  'hand_question',
  'pull_request_closed',
  'close_parent'
]);

/** One handler per command: a command without one does not compile. */
const HANDLERS: { readonly [T in Command['type']]: Handler<T> } = {
  submit_request: submitRequest,
  accept,
  decline,
  post_spec: postSpec,
  approve,
  keep_whole: keepWhole,
  propose_approval: proposeApproval,
  discard_proposal: discardProposal,
  request_changes: requestChanges,
  dispatch,
  claim,
  release,
  push,
  unchanged,
  review,
  choose,
  plan_approval: planApproval,
  merged,
  close_merged: closeMerged,
  ci_failed: ciFailed,
  pull_request_closed: pullRequestClosed,
  github_review: githubReview,
  outside_push: outsidePush,
  hold_for_spend: holdForSpend,
  block,
  add_question: addQuestion,
  answer,
  guard_words: guardWords,
  pause,
  resume,
  force_model: forceModel,
  hand_question: handQuestion,
  cancel,
  close_parent: closeParent
};

/** Ties a command to the handler of its own type, which the table's lookup alone does not. */
const handle = <T extends Command['type']>(
  task: Task,
  command: Extract<Command, { type: T }> & { readonly type: T },
  actor: Actor,
  context: DecideContext
): Decision => {
  const type: T = command.type;
  return HANDLERS[type](task, command, actor, context);
};

export const decide = (
  task: Task,
  command: Command,
  actor: Actor,
  context: DecideContext
): Decision => {
  if (TERMINAL_STAGES.has(task.stage)) {
    return fail('terminal');
  }
  if (!ALLOWED_WHILE_HELD.has(command.type)) {
    if (task.blocked) return fail('blocked');
    if (task.paused) return fail('paused');
  }
  return handle(task, command, actor, context);
};
