import { clip } from '@officina/core';
import { listRunEvents, type RunEventRow } from '@officina/db';
import type { Pool } from 'pg';

const text = (value: unknown, max: number): string => {
  const raw =
    typeof value === 'string'
      ? value
      : Array.isArray(value)
        ? value
            .map((part) =>
              part && typeof part === 'object' && 'text' in part ? String(part.text) : ''
            )
            .join('')
        : '';
  return clip(raw, max);
};

/** What a tool call was about: its command, file or query, else its whole input, cut short. */
const toolSummary = (input: Record<string, unknown>): string => {
  for (const key of ['command', 'file_path', 'path', 'pattern', 'url', 'query']) {
    if (typeof input[key] === 'string') return String(input[key]);
  }
  return JSON.stringify(input).slice(0, 400);
};

/** One entry of the log, before the event's own id and time. */
type LogLine =
  | { readonly kind: 'message' | 'brief'; readonly text: string }
  | { readonly kind: 'thinking' }
  | {
      readonly kind: 'tool';
      /** The session's id for the call, which its result names: calls made at once end in any order. */
      readonly callId: string;
      readonly name: string;
      readonly summary: string;
    }
  | {
      readonly kind: 'tool_result';
      readonly callId: string;
      readonly text: string;
      readonly isError: boolean;
    }
  | { readonly kind: 'submitted'; readonly outcome: string }
  | { readonly kind: 'feedback' | 'error'; readonly text: string }
  | { readonly kind: 'status'; readonly status: string }
  | { readonly kind: 'officina'; readonly type: string; readonly payload: unknown };

type LogEntry = { readonly id: string; readonly at: Date } & LogLine;

type Payload = RunEventRow['payload'];

const toolLine = (payload: Payload): LogLine => ({
  kind: 'tool',
  callId: String(payload.id),
  name: String(payload.name ?? 'tool'),
  summary: toolSummary((payload.input ?? {}) as Record<string, unknown>)
});

const toolResultLine = (payload: Payload): LogLine => ({
  kind: 'tool_result',
  callId: String(payload.tool_use_id ?? payload.mcp_tool_use_id),
  text: text(payload.content, 4_000),
  isError: payload.is_error === true
});

const submittedLine = (payload: Payload): LogLine => ({
  kind: 'submitted',
  outcome: String(
    (payload.input as { result?: { outcome?: string } } | undefined)?.result?.outcome ?? 'result'
  )
});

/** The answer to a submitted result, when it was refused: an accepted one says nothing new. */
const feedbackLine = (payload: Payload): LogLine | undefined =>
  payload.is_error === true ? { kind: 'feedback', text: text(payload.content, 4_000) } : undefined;

const errorLine = (payload: Payload): LogLine => ({
  kind: 'error',
  text: JSON.stringify(payload.error ?? payload).slice(0, 2_000)
});

/** Each session event the log shows, by its type; one that is not here is dropped. */
const SESSION_LINES: ReadonlyMap<string, (payload: Payload) => LogLine | undefined> = new Map<
  string,
  (payload: Payload) => LogLine | undefined
>([
  ['agent.message', (payload) => ({ kind: 'message', text: text(payload.content, 20_000) })],
  ['agent.thinking', () => ({ kind: 'thinking' })],
  ['agent.tool_use', toolLine],
  ['agent.mcp_tool_use', toolLine],
  ['agent.tool_result', toolResultLine],
  ['agent.mcp_tool_result', toolResultLine],
  ['agent.custom_tool_use', submittedLine],
  ['user.message', (payload) => ({ kind: 'brief', text: text(payload.content, 20_000) })],
  ['user.custom_tool_result', feedbackLine],
  ['session.status_running', () => ({ kind: 'status', status: 'running' })],
  ['session.status_idle', () => ({ kind: 'status', status: 'idle' })],
  ['session.status_terminated', () => ({ kind: 'status', status: 'terminated' })],
  ['session.error', errorLine]
]);

const OFFICINA = 'officina.';

const lineOf = ({ type, payload }: RunEventRow): LogLine | undefined =>
  type.startsWith(OFFICINA)
    ? { kind: 'officina', type: type.slice(OFFICINA.length), payload }
    : SESSION_LINES.get(type)?.(payload);

/**
 * A run's session events as a readable log. Model spans and usage are dropped; tool output is
 * truncated, since the full session stays one click away in the Console.
 */
export const logEntries = (events: readonly RunEventRow[]): LogEntry[] =>
  events.flatMap((event) => {
    const line = lineOf(event);
    return line ? [{ id: event.id, at: event.createdAt, ...line }] : [];
  });

/** How many run events one page of a run log reads. */
export const RUN_LOG_PAGE = 500;

/**
 * One page of a run's log. `more` says whether events are left past `cursor`: a page can hold
 * fewer entries than events read, since the log drops some, so its length tells the board nothing.
 */
export const runLog = async (pool: Pool, runId: string, afterId: number) => {
  const events = await listRunEvents(pool, runId, afterId, RUN_LOG_PAGE);
  return {
    entries: logEntries(events),
    cursor: events.at(-1)?.id ?? String(afterId),
    more: events.length === RUN_LOG_PAGE
  };
};
