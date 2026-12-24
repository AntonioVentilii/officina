import { TrialError } from '@officina/engine';
import { required } from './cli-clients';
import { runCommand } from './cli-commands';
import { parseCommandLine } from './cli-flags';
import { USAGE } from './cli-usage';
import { logToStderr } from './log';
import { createPool } from './pool';
import { SetupError } from './setup';
import { TaskCommandError } from './task-errors';

/**
 * Arguments may arrive base64-encoded as one JSON array (`--b64 <data>`), which is how the local
 * wrapper passes text with spaces and quotes through a remote shell without any quoting surprises.
 */
export const decodeArgs = (argv: readonly string[]): string[] =>
  argv[0] === '--b64' && argv[1]
    ? (JSON.parse(Buffer.from(argv[1], 'base64').toString('utf8')) as string[])
    : [...argv];

const main = async () => {
  const { positionals, values } = parseCommandLine(decodeArgs(Bun.argv.slice(2)));
  // `scripts/officina` with no arguments asks for this; it needs no database.
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const pool = createPool({ connectionString: required('DATABASE_URL'), log: logToStderr });
  try {
    await runCommand({ pool, flags: values }, positionals);
  } finally {
    await pool.end();
  }
};

/** Errors that say what to fix, printed as their message alone. */
const EXPECTED_ERRORS = [SetupError, TaskCommandError, TrialError];

if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(EXPECTED_ERRORS.some((type) => error instanceof type) ? error.message : error);
    process.exit(1);
  });
}
