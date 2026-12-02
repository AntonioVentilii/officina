import type { RunUsage } from '@officina/core';
import type { ManagedAgentsPort, SessionEvent, SessionThread } from './port';

/**
 * The primary thread of a finished session, the one that runs the session's agent, with every
 * event it sent, oldest first.
 */
export interface ThreadRecord {
  readonly thread: SessionThread;
  readonly events: readonly SessionEvent[];
}

export interface SessionMeasure {
  readonly agentName: string;
  readonly usage: RunUsage;
  /** The model requests the session's agent made. */
  readonly requests: number;
  /** The largest prompt one of them sent: its uncached input, cache reads and cache writes. */
  readonly peakContext: number;
}

const field = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;

const numberField = (value: unknown, name: string): number => {
  const found = field(value, name);
  return typeof found === 'number' ? found : 0;
};

/** What a session's agent spent and how large its context grew, to compare builds of one task. */
export const measureSession = ({ thread, events }: ThreadRecord): SessionMeasure => {
  const prompts = events
    .filter((event) => event.type === 'span.model_request_end')
    .map(({ model_usage: usage }) =>
      ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce(
        (sum, name) => sum + numberField(usage, name),
        0
      )
    );
  return {
    agentName: thread.agentName,
    usage: thread.usage,
    requests: prompts.length,
    peakContext: Math.max(0, ...prompts)
  };
};

/** A session's primary thread with its events, read from the API once the session has stopped. */
export const readSession = async (
  port: ManagedAgentsPort,
  sessionId: string
): Promise<ThreadRecord> => {
  const thread = (await port.sessionThreads(sessionId)).find(({ parentId }) => parentId === null);
  if (!thread) throw new Error(`session ${sessionId} has no primary thread`);
  const events: SessionEvent[] = [];
  for await (const event of port.threadEvents(sessionId, thread.id)) events.push(event);
  return { thread, events };
};
