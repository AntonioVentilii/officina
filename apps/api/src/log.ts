/** Writes one line of the server's log: what happened, and its details. */
export type Log = (message: string, details?: Record<string, unknown>) => void;
