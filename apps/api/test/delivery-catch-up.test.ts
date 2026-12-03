import { describe, expect, test } from 'bun:test';
import { STALE_CLAIM_MS } from '@officina/db';
import type { GitHubClient, WebhookDelivery } from '@officina/github';
import { createDeliveryCatchUp } from '../src/catch-up';

const DAY_MS = 24 * 60 * 60 * 1000;
const MARGIN_MS = 2 * 60 * 1000;

const delivery = (id: number, guid: string, statusCode: number): WebhookDelivery => ({
  id: String(id),
  guid,
  deliveredAt: id * 1000,
  statusCode,
  event: 'pull_request_review'
});

/** GitHub's delivery log, which records every read and every redelivery asked for. */
const fakeLog = (deliveries: WebhookDelivery[]) => {
  const reads: number[] = [];
  const redelivered: string[] = [];
  let listing: Error | null = null;
  const refused = new Set<string>();
  const github: Pick<GitHubClient, 'webhookDeliveries' | 'redeliverWebhook'> = {
    webhookDeliveries: async (since) => {
      reads.push(since);
      if (listing) throw listing;
      return deliveries;
    },
    redeliverWebhook: async (id) => {
      redelivered.push(id);
      if (refused.has(id)) throw new Error('GitHub 422 on redelivery');
    }
  };
  return {
    github,
    reads,
    redelivered,
    refuse: (id: string) => refused.add(id),
    failListing: (error: Error | null) => {
      listing = error;
    }
  };
};

describe('the webhook redelivery catch-up', () => {
  test('the first sweep reads back three days and redelivers a failed delivery, the second asks for nothing', async () => {
    let clock = 10 * DAY_MS;
    const log = fakeLog([delivery(3, 'answered', 200), delivery(2, 'missed', 502)]);
    const catchUp = createDeliveryCatchUp(log.github, () => clock);
    expect(await catchUp.sweep()).toEqual({
      requested: [{ guid: 'missed', event: 'pull_request_review' }],
      failures: []
    });
    expect(log.reads).toEqual([7 * DAY_MS]);
    expect(log.redelivered).toEqual(['2']);
    const firstStart = clock;
    clock += 60_000;
    expect(await catchUp.sweep()).toEqual({ requested: [], failures: [] });
    expect(log.reads.at(-1)).toBe(firstStart - MARGIN_MS);
    expect(log.redelivered).toEqual(['2']);
  });

  test('a sweep asked for while one runs is skipped, so only the running one reports', async () => {
    const log = fakeLog([delivery(1, 'missed', 502)]);
    const catchUp = createDeliveryCatchUp(log.github, () => 10 * DAY_MS);
    const first = catchUp.sweep();
    expect(await catchUp.sweep()).toBeNull();
    expect(await first).toEqual({
      requested: [{ guid: 'missed', event: 'pull_request_review' }],
      failures: []
    });
    expect(log.reads).toHaveLength(1);
    await catchUp.sweep();
    expect(log.reads).toHaveLength(2);
    expect(log.redelivered).toEqual(['1']);
  });

  test('a redelivery that failed again is asked for again, three times at most', async () => {
    let clock = 10 * DAY_MS;
    const attempts = [delivery(1, 'flaky', 500)];
    const log = fakeLog(attempts);
    const catchUp = createDeliveryCatchUp(log.github, () => clock);
    await catchUp.sweep();
    expect(await catchUp.sweep()).toEqual({ requested: [], failures: [] });
    // Each failed attempt is listed first, in the same second as the request that made it, and
    // is asked for once it is older than a claim's life.
    for (const attempt of [2, 3, 4]) {
      attempts.unshift({ ...delivery(attempt, 'flaky', 500), deliveredAt: clock });
      clock += STALE_CLAIM_MS + 60_000;
      await catchUp.sweep();
    }
    expect(log.redelivered).toEqual(['1', '2', '3']);
  });

  test("a failed delivery no older than a claim's life waits for a later sweep, which still reads it", async () => {
    let clock = 10 * DAY_MS;
    const recent: WebhookDelivery = {
      ...delivery(1, 'claimed', 502),
      deliveredAt: clock - 5 * 60_000
    };
    const log = fakeLog([recent]);
    const catchUp = createDeliveryCatchUp(log.github, () => clock);
    expect(await catchUp.sweep()).toEqual({ requested: [], failures: [] });
    expect(log.redelivered).toEqual([]);
    clock = recent.deliveredAt + STALE_CLAIM_MS;
    expect(await catchUp.sweep()).toEqual({ requested: [], failures: [] });
    clock += 1;
    expect(await catchUp.sweep()).toEqual({
      requested: [{ guid: 'claimed', event: 'pull_request_review' }],
      failures: []
    });
    expect(log.reads.at(-1)).toBe(recent.deliveredAt);
    expect(log.redelivered).toEqual(['1']);
  });

  test('a refused redelivery is reported and not asked for again', async () => {
    const log = fakeLog([delivery(1, 'missed', 500)]);
    log.refuse('1');
    const catchUp = createDeliveryCatchUp(log.github, () => DAY_MS);
    expect(await catchUp.sweep()).toEqual({
      requested: [],
      failures: [
        { guid: 'missed', event: 'pull_request_review', error: 'GitHub 422 on redelivery' }
      ]
    });
    expect(await catchUp.sweep()).toEqual({ requested: [], failures: [] });
    expect(log.redelivered).toEqual(['1']);
  });

  test('a failed listing throws and keeps the window where it was', async () => {
    let clock = 10 * DAY_MS;
    const log = fakeLog([delivery(1, 'missed', 500)]);
    const catchUp = createDeliveryCatchUp(log.github, () => clock);
    log.failListing(new Error('GitHub 502 on /app/hook/deliveries'));
    await expect(catchUp.sweep()).rejects.toThrow('GitHub 502');
    clock += 60_000;
    log.failListing(null);
    await catchUp.sweep();
    expect(log.reads).toEqual([7 * DAY_MS, 7 * DAY_MS]);
    expect(log.redelivered).toEqual(['1']);
  });
});
