/** One attempt at delivering the App's webhook, as GitHub's delivery log lists it. */
export interface WebhookDelivery {
  /** The attempt's id, as its exact digits: it passes 2^53, which a JavaScript number rounds. */
  readonly id: string;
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
 * answered with a 2xx, its newest attempt, so one per id. `asked` holds, for each id asked for
 * already, the attempt the request was made from: while that one is still the newest, the attempt
 * the request makes has not failed yet, and the id is left out. Attempts are told apart by their
 * own id, not by time, which GitHub gives to the second; on a tie the first listed wins, since
 * GitHub lists the newest first.
 */
export const deliveriesToRedeliver = (
  deliveries: readonly WebhookDelivery[],
  asked: ReadonlyMap<string, WebhookDelivery['id']>
): WebhookDelivery[] => {
  const newest = new Map<string, WebhookDelivery>();
  const answeredIds = new Set<string>();
  for (const delivery of deliveries) {
    if (answered(delivery)) answeredIds.add(delivery.guid);
    const kept = newest.get(delivery.guid);
    if (!kept || delivery.deliveredAt > kept.deliveredAt) newest.set(delivery.guid, delivery);
  }
  return [...newest.values()].filter(
    (delivery) => !answeredIds.has(delivery.guid) && asked.get(delivery.guid) !== delivery.id
  );
};
