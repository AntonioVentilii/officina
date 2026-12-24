/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { coalesce } from '../src/lib/coalesce';
import { latestOnly } from '../src/lib/latest';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Lets `ms` pass on a clock of the test's own, so a busy machine changes nothing. */
const pass = async (ms: number) => {
  for (let passed = 0; passed < ms; passed++) {
    jest.advanceTimersByTime(1);
    // What a timer resolved goes on before the next millisecond.
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  }
};

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

describe('coalesce', () => {
  test('a burst of calls costs one run', async () => {
    let runs = 0;
    const soon = coalesce(() => runs++, 5);
    soon();
    soon();
    soon();
    await pass(20);
    expect(runs).toBe(1);
  });

  test('calls during a run wait for it, then run once more', async () => {
    let running = 0;
    let most = 0;
    let runs = 0;
    const soon = coalesce(async () => {
      running++;
      most = Math.max(most, running);
      runs++;
      await wait(30);
      running--;
    }, 5);
    soon();
    await pass(10);
    soon();
    soon();
    await pass(100);
    expect(runs).toBe(2);
    expect(most).toBe(1);
  });

  test('loads land while events keep coming closer together than a load takes', async () => {
    const begin = latestOnly();
    let landed = 0;
    const load = async () => {
      const stale = begin();
      await wait(30);
      if (!stale()) landed++;
    };
    const soon = coalesce(load, 5);
    for (let event = 0; event < 12; event++) {
      soon();
      await pass(10);
    }
    expect(landed).toBeGreaterThan(0);
  });
});
