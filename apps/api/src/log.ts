/** Writes one line of the server's log: what happened, and its details. */
export type Log = (message: string, details?: Record<string, unknown>) => void;

const lineOf = (...[message, details]: Parameters<Log>): string =>
  JSON.stringify({ at: new Date().toISOString(), message, ...details });

/** The server's log. */
export const log: Log = (message, details) => console.log(lineOf(message, details));

/** The same line on stderr, for a failure nobody handles. */
export const logFailure: Log = (message, details) => console.error(lineOf(message, details));

/** The start of an error's stack: enough to find where it was thrown. */
export const stackOf = (error: unknown): string =>
  String(error instanceof Error ? error.stack : undefined)
    .split('\n')
    .slice(0, 8)
    .join('\n');
