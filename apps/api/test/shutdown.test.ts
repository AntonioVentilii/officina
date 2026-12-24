import { expect, spyOn, test } from 'bun:test';
import { stopOnSignals } from '../src/shutdown';

type Running = Parameters<typeof stopOnSignals>[0];
type Engine = Parameters<ReturnType<typeof stopOnSignals>['watch']>[0];

test('a signal stops the live runs before it waits for the scheduler, and the pool last', async () => {
  const listens = spyOn(process, 'on');
  const exited = Promise.withResolvers<unknown>();
  // The process under test is this one, so its exit is only heard.
  const exit = spyOn(process, 'exit').mockImplementation((code): never => {
    exited.resolve(code);
    return undefined as never;
  });
  const calls: string[] = [];
  const says = (name: string) => async () => void calls.push(name);
  try {
    // Only what a shutdown stops: each part says when it was.
    const running = {
      server: { stop: says('server') },
      realtime: { close: says('realtime') },
      pool: { end: says('pool') },
      log: () => {}
    };
    const engine = {
      scheduler: { stop: says('scheduler') },
      liveRuns: { stopAll: async () => Boolean(calls.push('live runs')) }
    };
    stopOnSignals(running as unknown as Running).watch(engine as unknown as Engine);
    process.emit('SIGTERM');
    expect(await exited.promise).toBe(0);
    expect(calls).toEqual(['live runs', 'scheduler', 'server', 'realtime', 'pool']);
  } finally {
    exit.mockRestore();
    for (const [signal, listener] of listens.mock.calls) process.off(signal, listener);
    listens.mockRestore();
  }
});
