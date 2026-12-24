import { EVERY_PROJECT, type LiveEvent } from '#lib/live-events.ts';
import { session } from '#lib/state/session.svelte.ts';

type Listener = (event: LiveEvent) => void;

/** How long to wait before opening the stream again after the server closed it. */
const RECONNECT_MS = 5000;

/** The server's change stream. Events only say what changed; each view refetches what it shows. */
class Live {
  status = $state<'connecting' | 'live' | 'offline'>('connecting');
  #source: EventSource | null = null;
  #listeners = new Set<Listener>();
  #retry: ReturnType<typeof setTimeout> | null = null;
  /** Whether the stream has opened or failed since the board connected it: its next open follows a gap. */
  #hadGap = false;

  connect() {
    if (this.#source) return;
    const source = new EventSource('/api/stream');
    this.#source = source;
    source.onopen = () => {
      // Nobody is told what changed during a gap, including one the browser reconnects after on its
      // own, so every view refreshes once.
      if (this.#hadGap) this.#emitAll();
      this.#hadGap = true;
      this.status = 'live';
    };
    source.onerror = () => {
      this.#hadGap = true;
      if (source.readyState !== EventSource.CLOSED) {
        this.status = 'connecting';
        return;
      }
      // The browser retries on its own only while the stream is open; an HTTP error (a deploy
      // restart, say) closes it for good, so it is opened again here.
      this.status = 'offline';
      source.close();
      this.#source = null;
      this.#retry ??= setTimeout(() => {
        this.#retry = null;
        this.connect();
      }, RECONNECT_MS);
      // The stream does not say why it was refused; an expired session shows only on its own load.
      session.load().catch(() => {});
    };
    for (const kind of ['task', 'run', 'members'] as const) {
      source.addEventListener(kind, (message) => {
        const event = JSON.parse((message as MessageEvent<string>).data) as LiveEvent;
        for (const listener of this.#listeners) listener(event);
      });
    }
  }

  #emitAll() {
    const event: LiveEvent = { kind: 'task', projectId: EVERY_PROJECT, number: 0 };
    for (const listener of this.#listeners) listener(event);
  }

  disconnect() {
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = null;
    this.#source?.close();
    this.#source = null;
    this.#hadGap = false;
    this.status = 'connecting';
  }

  subscribe(listener: Listener) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}

export const live = new Live();
