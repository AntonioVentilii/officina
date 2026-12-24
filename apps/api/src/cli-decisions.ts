import { need } from './cli-flags';
import type { TaskAction } from './decisions';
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

/** An answer in words, or an option picked from the question as `task show` gave it. */
const answerFor = (flags: ActionFlags): TaskAction => {
  if (flags.option === undefined) return { type: 'answer', text: need(flags.text, 'text') };
  const version = Number(need(flags.version, 'version'));
  if (!Number.isInteger(version) || version < 1)
    throw new TaskCommandError('--version must be the version task show gives with the options');
  return { type: 'answer', text: flags.text ?? '', option: flags.option, version };
};

/** The `task` subcommands that apply a decision, each from the flags it takes. */
const TASK_ACTIONS: Readonly<Record<string, (flags: ActionFlags) => TaskAction>> = {
  submit: () => ({ type: 'submit' }),
  accept: () => ({ type: 'accept' }),
  claim: () => ({ type: 'claim' }),
  approve: () => ({ type: 'approve' }),
  'hand-back': () => ({ type: 'release' }),
  changes: (flags) => ({ type: 'changes', note: need(flags.note, 'note') }),
  answer: answerFor,
  decline: (flags) => ({ type: 'decline', reason: need(flags.reason, 'reason') }),
  cancel: (flags) => ({ type: 'cancel', reason: need(flags.reason, 'reason') }),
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
