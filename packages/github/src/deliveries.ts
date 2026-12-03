/** One attempt at delivering the App's webhook, as GitHub's delivery log lists it. */
export interface WebhookDelivery {
  readonly id: number;
  /** The `X-GitHub-Delivery` id, shared by a delivery and all its redeliveries. */
  readonly guid: string;
  /** Epoch ms. */
  readonly deliveredAt: number;
  readonly statusCode: number;
  readonly event: string;
}

/** How far back a delivery can be redelivered: GitHub's own limit, three days. */
export const REDELIVERY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

const answered = (delivery: WebhookDelivery) =>
  delivery.statusCode >= 200 && delivery.statusCode < 300;

/**
 * The deliveries to ask GitHub to redeliver: for each delivery id (`guid`) no attempt of which was
 * answered with a 2xx, its newest attempt, so one per id. `asked` holds when each id was last asked
 * for (epoch ms): an id asked for at or after its newest attempt is left out, since the attempt
 * that request makes has not failed yet.
 */
export const deliveriesToRedeliver = (
  deliveries: readonly WebhookDelivery[],
  asked: ReadonlyMap<string, number>
): WebhookDelivery[] => {
  const newest = new Map<string, WebhookDelivery>();
  const answeredIds = new Set<string>();
  for (const delivery of deliveries) {
    if (answered(delivery)) answeredIds.add(delivery.guid);
    const kept = newest.get(delivery.guid);
    if (!kept || delivery.deliveredAt > kept.deliveredAt) newest.set(delivery.guid, delivery);
  }
  return [...newest.values()].filter(
    (delivery) =>
      !answeredIds.has(delivery.guid) &&
      (asked.get(delivery.guid) ?? -Infinity) < delivery.deliveredAt
  );
};
