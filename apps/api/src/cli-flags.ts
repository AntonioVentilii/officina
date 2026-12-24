import { parseArgs } from 'node:util';
import { isTaskNumber } from '@officina/core';
import { USAGE } from './cli-usage';
import { TaskCommandError } from './task-errors';

/** Every flag the CLI takes, whichever command reads it. */
const FLAGS = {
  workspace: { type: 'string' },
  repo: { type: 'string' },
  'owner-email': { type: 'string' },
  'owner-name': { type: 'string' },
  'config-file': { type: 'string' },
  number: { type: 'string' },
  title: { type: 'string' },
  body: { type: 'string' },
  request: { type: 'string' },
  note: { type: 'string' },
  text: { type: 'string' },
  reason: { type: 'string' },
  option: { type: 'string' },
  version: { type: 'string' },
  tier: { type: 'string' },
  as: { type: 'string' },
  email: { type: 'string' },
  name: { type: 'string' },
  role: { type: 'string' },
  domains: { type: 'string' },
  checked: { type: 'string', multiple: true },
  parent: { type: 'string' },
  after: { type: 'string', multiple: true },
  'skip-interview': { type: 'boolean' },
  interview: { type: 'boolean' },
  base: { type: 'string' },
  attempt: { type: 'string' },
  'budget-usd': { type: 'string' },
  session: { type: 'string' },
  'run-id': { type: 'string' },
  run: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' }
} as const;

/** The command line, split into its words and the flags. */
export const parseCommandLine = (args: string[]) =>
  parseArgs({ args, allowPositionals: true, options: FLAGS });

export type CommandFlags = ReturnType<typeof parseCommandLine>['values'];

export const need = (value: string | undefined, flag: string): string => {
  if (!value) throw new TaskCommandError(`missing --${flag}\n\n${USAGE}`);
  return value;
};

/** A task number a flag names, refused unless a task could have it. */
export const taskNumber = (value: string, flag: string): number => {
  const parsed = Number(value);
  if (!isTaskNumber(parsed)) throw new TaskCommandError(`--${flag} must be a task number`);
  return parsed;
};
