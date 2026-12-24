import { listenForChanges, locateRun, locateTask, pingConnection } from '@officina/db';
import { Client, type Pool } from 'pg';
import type { Log } from './log';
import { CONNECTION_LIMITS } from './pool';

export type BoardEvent =
  | { readonly kind: 'task'; readonly projectId: string; readonly number: number }
  | {
      readonly kind: 'run';
      readonly projectId: string;
      readonly number: number;
      readonly runId: string;
    }
  /** Something about the project's members changed, such as a name, which every view may show. */
  | { readonly kind: 'members'; readonly projectId: string };

export interface RealtimeHub {
  /**
   * `onGap` is told when changes may have been missed: once the hub listens again, and when it
   * closes, since nothing is announced after that.
   */
  subscribe(listener: (event: BoardEvent) => void, onGap?: () => void): () => void;
  close(): Promise<void>;
}

type Notification =
  | { kind: 'task'; taskId: string }
  | { kind: 'run'; runId: string }
  | { kind: 'members'; projectId: string };

/** The wait before a lost connection is opened again. */
export const RECONNECT_MS = 2_000;
// Something between the API and Fly Postgres drops a connection idle for 30 minutes, and a client
// that only listens looks idle. A trivial query every few minutes keeps it open.
const KEEPALIVE_MS = 5 * 60_000;

/**
 * Listens to the database's change channel and fans each change out to open boards. A task or run
 * never moves between projects, so where it belongs is looked up once and cached.
 */
export const startRealtime = async (input: {
  connectionString: string;
  pool: Pool;
  log: Log;
  keepaliveMs?: number;
  /** Shorter waits than the pool's, for a test. */
  limits?: { readonly query_timeout: number; readonly connectionTimeoutMillis: number };
}): Promise<RealtimeHub> => {
  const listeners = new Set<(event: BoardEvent) => void>();
  const gapListeners = new Set<() => void>();
  const taskPlaces = new Map<string, { projectId: string; number: number } | null>();
  const runPlaces = new Map<string, { projectId: string; number: number } | null>();
  /** The connection that listens; `giveUp` drops it and opens the next one. */
  let current: { readonly client: Client; readonly giveUp: (error: unknown) => void } | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const place = async (notification: Exclude<Notification, { kind: 'members' }>) => {
    if (notification.kind === 'task') {
      if (!taskPlaces.has(notification.taskId))
        taskPlaces.set(notification.taskId, await locateTask(input.pool, notification.taskId));
      return taskPlaces.get(notification.taskId) ?? null;
    }
    if (!runPlaces.has(notification.runId))
      runPlaces.set(notification.runId, await locateRun(input.pool, notification.runId));
    return runPlaces.get(notification.runId) ?? null;
  };

  const emit = async (raw: string | undefined) => {
    if (!raw || listeners.size === 0) return;
    const notification = JSON.parse(raw) as Notification;
    if (notification.kind === 'members') {
      for (const listener of listeners)
        listener({ kind: 'members', projectId: notification.projectId });
      return;
    }
    const found = await place(notification);
    if (!found) return;
    const event: BoardEvent =
      notification.kind === 'run'
        ? { kind: 'run', ...found, runId: notification.runId }
        : { kind: 'task', ...found };
    for (const listener of listeners) listener(event);
  };

  const connect = async (): Promise<void> => {
    if (closed) return;
    const next = new Client({
      ...CONNECTION_LIMITS,
      ...input.limits,
      connectionString: input.connectionString,
      application_name: 'officina-realtime'
    });
    next.on('notification', (message) => {
      emit(message.payload).catch((error: unknown) =>
        input.log('realtime event dropped', { error: (error as Error).message })
      );
    });
    // A connection that drops during its `LISTEN` both fails the query and emits 'error': only the
    // first of the two opens the next one, so the hub never listens twice.
    let dropped = false;
    const drop = (message: string, error: unknown) => {
      if (dropped) return;
      dropped = true;
      if (current?.client === next) current = null;
      next.end().catch(() => {});
      if (closed) return;
      input.log(message, { error: (error as Error).message });
      retry = setTimeout(() => void connect(), RECONNECT_MS);
    };
    next.on('error', (error) => drop('realtime connection lost', error));
    try {
      await next.connect();
      await listenForChanges(next);
    } catch (error) {
      drop('realtime connect failed', error);
    }
    if (dropped) return;
    if (closed) {
      await next.end().catch(() => {});
      return;
    }
    current = { client: next, giveUp: (error) => drop('realtime connection silent', error) };
    // Nobody sends again what changed while no connection listened, before the first one included.
    for (const onGap of gapListeners) onGap();
  };

  await connect();
  // A connection whose peer went silent emits no 'error': only its unanswered ping tells.
  const keepalive = setInterval(
    () => void (current && pingConnection(current.client).catch(current.giveUp)),
    input.keepaliveMs ?? KEEPALIVE_MS
  );

  return {
    subscribe: (listener, onGap) => {
      listeners.add(listener);
      if (onGap) gapListeners.add(onGap);
      return () => {
        listeners.delete(listener);
        if (onGap) gapListeners.delete(onGap);
      };
    },
    close: async () => {
      closed = true;
      clearInterval(keepalive);
      clearTimeout(retry);
      for (const onGap of gapListeners) onGap();
      await current?.client.end().catch(() => {});
    }
  };
};
