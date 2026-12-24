import { clip, ERROR_TEXT_MAX } from '@officina/core';
import type { RunOutcome, SessionError } from './outcome';
import type { SessionEvent } from './port';

const stopReason = (event: SessionEvent): string | undefined =>
  (event.stop_reason as { type?: string } | undefined)?.type;

/** Whether the session stopped with this event: terminated, or idle for anything but our answer. */
export const stops = (event: SessionEvent): boolean =>
  event.type === 'session.status_terminated' ||
  (event.type === 'session.status_idle' && stopReason(event) !== 'requires_action');

/** The error a `session.error` event reports. */
export const sessionErrorOf = (event: SessionEvent): SessionError => {
  const error = event.error as { type?: unknown; message?: unknown } | undefined;
  const message =
    typeof error?.message === 'string' ? error.message : JSON.stringify(event.error ?? null);
  return {
    type: typeof error?.type === 'string' ? error.type : 'unknown_error',
    message: clip(message, ERROR_TEXT_MAX)
  };
};

/** How a run ended when nothing says why it left no result. */
export const NO_RESULT: RunOutcome = { kind: 'no_result' };

const failure = (reason: string, error: SessionError | null): RunOutcome =>
  error ? { kind: 'failed', reason, error } : { kind: 'failed', reason };

/**
 * Why a session that stopped without a result left none, carrying the error it reported last, or
 * `no_result` when its stop says nothing more than that it finished.
 */
export const stopOutcome = (event: SessionEvent, error: SessionError | null): RunOutcome => {
  if (event.type === 'session.status_terminated') {
    return error ? failure('the session was terminated', error) : NO_RESULT;
  }
  const reason = stopReason(event);
  if (reason === 'budget_reached') return { kind: 'budget_reached' };
  if (reason === 'retries_exhausted') return failure('the session exhausted its retries', error);
  return NO_RESULT;
};
