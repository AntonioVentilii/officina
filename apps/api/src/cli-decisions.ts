import type { z } from 'zod';
import { checked, need } from './cli-flags';
import { answerSchema, noteSchema, reasonSchema, type TaskAction } from './decisions';
import { forcedTierFrom } from './forced-model';
import { TaskCommandError } from './task-errors';

/** The flags a task action may carry, as the command line gave them. */
interface ActionFlags {
  readonly note?: string | undefined;
  readonly text?: string | undefined;
  readonly reason?: string | undefined;
  readonly option?: string | undefined;
  readonly version?: string | undefined;
  readonly tier?: string | undefined;
}

const answered = (answer: z.input<typeof answerSchema>) =>
  checked(answerSchema, answer, { text: 'text', option: 'option' });

const noteFrom = (flags: ActionFlags) =>
  checked(noteSchema, { note: need(flags.note, 'note') }, { note: 'note' });

const reasonFrom = (flags: ActionFlags) =>
  checked(reasonSchema, { reason: need(flags.reason, 'reason') }, { reason: 'reason' });

/** An answer in words, or an option picked from the question as `task show` gave it. */
const answerFor = (flags: ActionFlags): TaskAction => {
  if (flags.option === undefined)
    return { type: 'answer', ...answered({ text: need(flags.text, 'text') }) };
  const version = Number(need(flags.version, 'version'));
  if (!Number.isInteger(version) || version < 1)
    throw new TaskCommandError('--version must be the version task show gives with the options');
  return { type: 'answer', ...answered({ text: flags.text, option: flags.option, version }) };
};

/** The `task` subcommands that apply a decision, each from the flags it takes. */
const TASK_ACTIONS: Readonly<Record<string, (flags: ActionFlags) => TaskAction>> = {
  submit: () => ({ type: 'submit' }),
  accept: () => ({ type: 'accept' }),
  claim: () => ({ type: 'claim' }),
  approve: () => ({ type: 'approve' }),
  'hand-back': () => ({ type: 'release' }),
  changes: (flags) => ({ type: 'changes', ...noteFrom(flags) }),
  answer: answerFor,
  decline: (flags) => ({ type: 'decline', ...reasonFrom(flags) }),
  cancel: (flags) => ({ type: 'cancel', ...reasonFrom(flags) }),
  'force-model': (flags) => ({
    type: 'force_model',
    tier: forcedTierFrom(need(flags.tier, 'tier'))
  })
};

/** The decision a `task` subcommand applies, or null for a subcommand that applies none. */
export const taskActionFor = (
  subcommand: string | undefined,
  flags: ActionFlags
): TaskAction | null => {
  // Only the table's own keys: a name like `constructor` is no subcommand.
  if (subcommand === undefined || !Object.hasOwn(TASK_ACTIONS, subcommand)) return null;
  return TASK_ACTIONS[subcommand]!(flags);
};
