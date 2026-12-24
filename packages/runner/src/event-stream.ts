import type { ManagedAgentsPort, SessionEvent } from './port';
import { stops } from './session-stop';

/** How many times a stream that closes before its session stops is opened again. */
export const MAX_STREAM_REOPENS = 5;

/**
 * The session's events, each once, until it stops. A stream can close while the session still
 * works; ending the run then would revoke its token under a builder still pushing. So it is opened
 * again, first, and the history read next, which holds whatever was sent while it was closed.
 */
export async function* untilStopped(
  port: ManagedAgentsPort,
  sessionId: string,
  first: AsyncIterable<SessionEvent>
): AsyncGenerator<SessionEvent> {
  const seen = new Set<string>();
  let stream = first;
  const unseen = async function* (events: AsyncIterable<SessionEvent>) {
    for await (const event of events) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      yield event;
    }
  };
  for (let reopened = 0; ; reopened++) {
    for await (const event of unseen(stream)) {
      yield event;
      if (stops(event)) return;
    }
    if (reopened === MAX_STREAM_REOPENS) return;
    stream = await port.openStream(sessionId);
    for await (const event of unseen(port.listEvents(sessionId))) {
      yield event;
      if (stops(event)) return;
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
