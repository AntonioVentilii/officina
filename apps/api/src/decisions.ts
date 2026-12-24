import {
  INPUT_LIMITS,
  findOption,
  optionAnswer,
  type Command,
  type ModelTier
} from '@officina/core';
import {
  addComment,
  applyCommandIn,
  buildRunInProgress,
  findTaskIdByNumber,
  handInUnderWay,
  inTransaction,
  loadTask,
  lockTaskLinks,
  openSplitSubtasks
} from '@officina/db';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { ERROR_TEXT, TaskCommandError } from './task-errors';
import { actorOf, resolveTarget, type ProjectActor, type Target } from './task-target';

export type TaskAction =
  | { readonly type: 'submit' }
  | { readonly type: 'accept' }
  | { readonly type: 'claim' }
  | { readonly type: 'release' }
  | { readonly type: 'approve' }
  | { readonly type: 'propose_approval' }
  | { readonly type: 'discard_proposal' }
  | { readonly type: 'pause' }
  | { readonly type: 'resume' }
  | { readonly type: 'changes'; readonly note: string }
  | { readonly type: 'keep_whole' }
  /**
   * With `option`, the letter of an option the question offers, `version` the task version the
   * question was read at, and `text` an optional note.
   */
  | {
      readonly type: 'answer';
      readonly text: string;
      readonly option?: string | undefined;
      readonly version?: number | undefined;
    }
  | { readonly type: 'cancel'; readonly reason: string }
  | { readonly type: 'decline'; readonly reason: string }
  | { readonly type: 'close_merged'; readonly reason: string }
  /** `null` gives the choice of model back to the engine's rule. */
  | { readonly type: 'force_model'; readonly tier: ModelTier | null }
  | { readonly type: 'hand_question'; readonly memberId: string };

/** What should change, in the words of who asks, held to the same limits from the board and the CLI. */
export const noteSchema = z.strictObject({
  note: z.string().trim().min(1).max(INPUT_LIMITS.note)
});

/** Why a task is declined, cancelled or closed, held to the same limits from both. */
export const reasonSchema = z.strictObject({
  reason: z.string().trim().min(1).max(INPUT_LIMITS.reason)
});

/**
 * An answer from either: a free one is its text; a picked option is its letter, with `text` as an
 * optional note and `version` the task version the question was read at.
 */
export const answerSchema = z.strictObject({
  text: z.string().trim().max(INPUT_LIMITS.answer).default(''),
  option: z.string().trim().min(1).max(INPUT_LIMITS.option).optional(),
  version: z.number().int().positive().optional()
});

const toCommand = (action: TaskAction): Command => {
  switch (action.type) {
    case 'submit':
      return { type: 'submit_request' };
    case 'changes':
      return { type: 'request_changes', note: action.note };
    case 'answer':
      return {
        type: 'answer',
        text: action.text,
        ...(action.option === undefined ? {} : { option: action.option })
      };
    case 'cancel':
    case 'decline':
    case 'close_merged':
      return { type: action.type, reason: action.reason };
    case 'force_model':
      return { type: 'force_model', tier: action.tier };
    case 'hand_question':
      return { type: 'hand_question', memberId: action.memberId };
    // The rest carry nothing but the command they name.
    default:
      return { type: action.type };
  }
};

const QUESTION_CHANGED =
  'the task changed since you read this question; look at it again and choose again';

/** The option picked from the question as the person read it, refused once the task moved on. */
const pickedOption = async (
  pool: Pool,
  taskId: string,
  key: string,
  version: number | undefined
) => {
  if (version === undefined)
    throw new TaskCommandError(
      'a picked option needs the version of the question it was read at',
      400
    );
  const stored = await loadTask(pool, taskId);
  if (stored && stored.version !== version) throw new TaskCommandError(QUESTION_CHANGED);
  const option = findOption(stored?.task.blocked?.options, key);
  if (!option) throw new TaskCommandError('the open question offers no such option');
  return { option, version };
};

/**
 * The answer as the thread keeps it. A picked option is written out by its letter and label, and
 * holds only for the task version the person read the question at, so a question asked meanwhile,
 * even with the same words, is never answered by it.
 */
const resolveAnswer = async (
  pool: Pool,
  taskId: string,
  action: TaskAction
): Promise<{ action: TaskAction; expectedVersion?: number }> => {
  if (action.type !== 'answer') return { action };
  if (action.option === undefined) {
    if (!action.text.trim()) throw new TaskCommandError('write an answer or pick an option', 400);
    return { action };
  }
  const { option, version } = await pickedOption(pool, taskId, action.option, action.version);
  return {
    // The letter goes on with the answer: the size check's own option grants what it offers.
    action: {
      type: 'answer',
      text: optionAnswer(action.option, option, action.text),
      option: action.option
    },
    expectedVersion: version
  };
};

/**
 * A build is handed back only once no agent run is left on it: the scheduler stops a run taken over
 * from the agent on its next pass, and a run still going when the build is handed back would no
 * longer count as taken over, so its result could land once the agent is given the build again.
 */
const refuseWhileAgentRuns = async (client: PoolClient, taskId: string) => {
  if (await buildRunInProgress(client, taskId))
    throw new TaskCommandError(
      "the agent's run on this build is still being stopped; hand it back again in a minute"
    );
};

/** No decision changes a task while a build is being handed in on it, from any board or the CLI. */
const refuseWhileHandingIn = async (client: PoolClient, taskId: string) => {
  if (await handInUnderWay(client, taskId))
    throw new TaskCommandError('this build is being handed in; wait for it to finish');
};

/** Applies one person's decision to a task, as that person. */
export const actOnTask = async (
  pool: Pool,
  input: Target & { readonly number: number; readonly action: TaskAction }
): Promise<{ stage: string; satisfied?: boolean }> =>
  actOnTaskAs(pool, {
    ...(await resolveTarget(pool, input)),
    number: input.number,
    action: input.action
  });

export const actOnTaskAs = async (
  pool: Pool,
  input: ProjectActor & { readonly number: number; readonly action: TaskAction }
): Promise<{ stage: string; satisfied?: boolean }> => {
  const { projectId } = input;
  const actor = actorOf(input);
  const taskId = await findTaskIdByNumber(pool, projectId, input.number);
  if (!taskId) throw new TaskCommandError(`task #${input.number} not found`);
  const { action, expectedVersion } = await resolveAnswer(pool, taskId, input.action);
  const result = await inTransaction(pool, async (client) => {
    // Approving a split links its sub-tasks under the task's row lock, so the project's link
    // lock comes first, in the order every link change takes them.
    if (action.type === 'approve') await lockTaskLinks(client, projectId);
    return applyCommandIn(client, {
      taskId,
      command: toCommand(action),
      actor,
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
      // In the same transaction as the decision: someone not allowed to answer leaves no comment, and
      // a build is not handed back while an agent's run on it is still being stopped.
      onApplied: async (client, after) => {
        await refuseWhileHandingIn(client, taskId);
        if (action.type === 'release') await refuseWhileAgentRuns(client, taskId);
        if (action.type === 'answer') await addComment(client, taskId, actor, action.text);
        // An approval that moves a proposed split on approved the split: its sub-tasks open with it.
        if (action.type === 'approve' && after.stage === 'ready' && after.splitProposed)
          await openSplitSubtasks(client, { taskId, actor });
      }
    });
  });
  if (!result.ok) throw new TaskCommandError(ERROR_TEXT[result.error]);
  const recorded = result.events.find((event) => event.type === 'approval_recorded');
  return {
    stage: result.task.stage,
    ...(recorded && recorded.type === 'approval_recorded' ? { satisfied: recorded.satisfied } : {})
  };
};
