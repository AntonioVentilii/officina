/** Writes one line of the server's log: what happened, and its details. */
export type Log = (message: string, details?: Record<string, unknown>) => void;

/** The log of a command that prints its result: on stderr, so the output holds only that. */
export const logToStderr: Log = (message, details) =>
  console.error(message, JSON.stringify(details ?? {}));
