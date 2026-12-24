import type { Pool } from 'pg';
import type { RunningEngine } from './engine';
import type { Log } from './log';
import type { RealtimeHub } from './realtime';

// Fly kills the machine 5 seconds after the signal (its default `kill_timeout`), and a build's token
// and session must be stopped before that.
const STOP_RUNS_DEADLINE_MS = 4_000;

/** What a shutdown stops of the engine. */
interface Stoppable {
  readonly scheduler: Pick<RunningEngine['scheduler'], 'stop'>;
  readonly liveRuns: Pick<RunningEngine['liveRuns'], 'stopAll'>;
}

/**
 * Stops the process in order when the platform asks it to. The engine starts after the server
 * listens, so it is handed over with `watch` once it runs; a signal before that stops the rest.
 */
export const stopOnSignals = (running: {
  readonly server: { stop(): Promise<unknown> };
  readonly realtime: Pick<RealtimeHub, 'close'>;
  readonly pool: Pick<Pool, 'end'>;
  readonly log: Log;
}) => {
  const { server, realtime, pool, log } = running;
  let engine: Stoppable | undefined;

  const shutdown = async (signal: string) => {
    log('shutting down', { signal });
    // First: the pass the scheduler waits for can take longer than the platform does.
    if (engine && !(await engine.liveRuns.stopAll(STOP_RUNS_DEADLINE_MS)))
      log('live runs not all stopped before the deadline');
    await engine?.scheduler.stop();
    // Together: the server takes no new board while it waits for the open ones, whose streams only
    // the closing hub ends.
    await Promise.all([server.stop(), realtime.close()]);
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  return {
    watch: (started: Stoppable) => {
      engine = started;
    }
  };
};
