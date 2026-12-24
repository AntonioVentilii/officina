import type { BoardApiDependencies } from './api-dependencies';
import type { BoardEvent } from './realtime';
import { projectIdsOf, signedIn, type Signed } from './session-viewer';

const HEARTBEAT_MS = 25_000;

/** The live board: server-sent events that say what changed in the signed-in member's projects. */
export const createStream = (deps: BoardApiDependencies) => {
  const { pool } = deps;
  return (signed: Signed, request: Request) => {
    let projectIds = projectIdsOf(signed);
    const encoder = new TextEncoder();
    let cleanup = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const close = () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        const send = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            cleanup();
          }
        };
        send(': connected\n\n');
        const unsubscribe =
          deps.realtime?.subscribe(
            (event: BoardEvent) => {
              if (projectIds.has(event.projectId))
                send(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`);
            },
            // The browser opens an ended stream again, and the board then reads everything again.
            close
          ) ?? (() => {});
        // Proxies close idle connections; a comment line every so often keeps the stream open. Each
        // beat reads the session and the member's projects again, so signing out or leaving a
        // project ends what this connection hears without waiting for it to drop.
        const heartbeat = setInterval(() => {
          signedIn(pool, request).then((current) => {
            projectIds = projectIdsOf(current);
            send(': ping\n\n');
          }, close);
        }, deps.heartbeatMs ?? HEARTBEAT_MS);
        cleanup = () => {
          clearInterval(heartbeat);
          unsubscribe();
        };
        request.signal.addEventListener('abort', close);
      },
      cancel() {
        cleanup();
      }
    });
    return new Response(body, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no'
      }
    });
  };
};
