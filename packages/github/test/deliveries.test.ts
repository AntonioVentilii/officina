import { describe, expect, test } from 'bun:test';
import { deliveriesToRedeliver, type WebhookDelivery } from '../src';

const delivery = (
  id: number,
  guid: string,
  statusCode: number,
  deliveredAt = id * 1000
): WebhookDelivery => ({
  id: String(id),
  guid,
  deliveredAt,
  statusCode,
  event: 'pull_request_review'
});

describe('deliveries to redeliver', () => {
  test('a delivery no attempt answered with a 2xx is picked once, at its newest attempt', () => {
    const picked = deliveriesToRedeliver(
      [delivery(3, 'a', 502), delivery(1, 'a', 0), delivery(2, 'a', 500)],
      new Set()
    );
    expect(picked.map((d) => d.id)).toEqual(['3']);
  });

  test('a delivery that failed and was then answered is not picked', () => {
    expect(
      deliveriesToRedeliver([delivery(2, 'a', 202), delivery(1, 'a', 503)], new Set())
    ).toEqual([]);
    expect(deliveriesToRedeliver([delivery(1, 'a', 200)], new Set())).toEqual([]);
  });

  test('a delivery already asked for is not picked again', () => {
    const picked = deliveriesToRedeliver(
      [delivery(1, 'a', 502), delivery(2, 'b', 502)],
      new Set(['a'])
    );
    expect(picked.map((d) => d.guid)).toEqual(['b']);
  });
});
