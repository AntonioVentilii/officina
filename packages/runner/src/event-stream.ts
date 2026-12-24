import type { ManagedAgentsPort, SessionEvent } from './port';

/** How many times a stream that closes or fails before its session stops is opened again. */
export const MAX_STREAM_REOPENS = 5;

/**
 * The session's events, each once, for a reader who leaves once one says it stopped. A stream can
 * close while the session still works, or fail with its connection; ending the run then would revoke
 * its token under a builder still pushing. So it is opened again, first, and the history read next, which holds whatever was
 * sent while it was closed. Only a failure of the last attempt is the run's own.
 */
export async function* sessionEvents(
  port: ManagedAgentsPort,
  sessionId: string,
  first: AsyncIterable<SessionEvent>
): AsyncGenerator<SessionEvent> {
  const seen = new Set<string>();
  const reopened = async function* () {
    const stream = await port.openStream(sessionId);
    try {
      yield* port.listEvents(sessionId);
      yield* stream;
    } finally {
      // The history may already hold the end, so the stream is closed also when it was never read.
      await stream[Symbol.asyncIterator]().return?.();
    }
  };
  for (let attempt = 0; attempt <= MAX_STREAM_REOPENS; attempt++) {
    try {
      for await (const event of attempt === 0 ? first : reopened()) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        yield event;
      }
    } catch (error) {
      if (attempt === MAX_STREAM_REOPENS) throw error;
    }
  }
}

/**
 * The stream's events until `deadlineMs` passes, then none: `passed()` says whether the deadline
 * ended them. A stream closed early is closed at its source too, except one that is hung past the
 * deadline, which is left without waiting on it.
 */
export const untilDeadline = (stream: AsyncIterable<SessionEvent>, deadlineMs: number) => {
  let passed = false;
  async function* events() {
    const iterator = stream[Symbol.asyncIterator]();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'deadline'>((resolve) => {
      timer = setTimeout(() => resolve('deadline'), deadlineMs);
    });
    try {
      for (;;) {
        const next = await Promise.race([iterator.next(), deadline]);
        if (next === 'deadline') {
          passed = true;
          return;
        }
        if (next.done) return;
        yield next.value;
      }
    } finally {
      clearTimeout(timer);
      const closing = Promise.resolve(iterator.return?.()).catch(() => {});
      if (!passed) await closing;
    }
  }
  return { events: events(), passed: () => passed };
};
