import { parseArgs } from 'node:util';
import { errorText } from '@officina/core';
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

/** A mistake in the command line, told with everything the CLI takes. */
const misused = (problem: string) => new TaskCommandError(`${problem}\n\n${USAGE}`);

const parsed = (args: string[]) => {
  try {
    return parseArgs({ args, allowPositionals: true, options: FLAGS });
  } catch (error) {
    throw misused(errorText(error));
  }
};

/**
 * The command line, split into the words of its command and the flags. Any other loose word is
 * refused: it is mostly the rest of a value typed without quotes, which would be cut to its start.
 */
export const parseCommandLine = (args: string[]) => {
  const line = parsed(args);
  const loose = line.positionals[line.positionals[0] === 'task' ? 2 : 1];
  if (loose !== undefined)
    throw misused(
      `"${loose}" belongs to no flag: quote a value with spaces, and repeat the flag for each value`
    );
  return line;
};

export type CommandFlags = ReturnType<typeof parseCommandLine>['values'];

export const need = (value: string | undefined, flag: string): string => {
  if (!value) throw misused(`missing --${flag}`);
  return value;
};

/** A task number a flag names, refused unless it is a positive integer. */
export const taskNumber = (value: string, flag: string): number => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1)
    throw new TaskCommandError(`--${flag} must be a task number`);
  return parsed;
};
