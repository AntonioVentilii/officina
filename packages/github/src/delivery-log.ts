import type { AppAuth } from './app-auth';
import type { WebhookDelivery } from './deliveries';
import { PAGE_SIZE } from './http';

/** One entry of the App webhook's delivery log, as GitHub sends it. */
interface RawDelivery {
  /** Read as its exact digits (`DELIVERY_ID_KEYS`): GitHub's delivery ids pass 2^53. */
  readonly id: string;
  readonly guid: string;
  readonly delivered_at: string;
  readonly status_code: number;
  readonly event: string;
}

/** The keys of a delivery log entry whose numbers are ids, read as their exact digits. */
const DELIVERY_ID_KEYS: ReadonlySet<string> = new Set(['id']);

/** The App webhook's delivery log, read and asked to deliver again. */
export const createDeliveryCalls = ({ request, requestPage, appToken }: AppAuth) => {
  /**
   * The App webhook's deliveries made at or after `since` (epoch ms), newest first, read page by
   * page until a page reaches back past `since`.
   */
  const webhookDeliveries = async (since: number): Promise<WebhookDelivery[]> => {
    const token = appToken();
    const deliveries: WebhookDelivery[] = [];
    let path: string | null = `/app/hook/deliveries?per_page=${PAGE_SIZE}`;
    while (path) {
      const page: { body: RawDelivery[]; next: string | null } = await requestPage<RawDelivery[]>(
        path,
        { token, exactDigits: DELIVERY_ID_KEYS }
      );
      const read = page.body.map((raw) => ({
        id: raw.id,
        guid: raw.guid,
        deliveredAt: Date.parse(raw.delivered_at),
        statusCode: raw.status_code,
        event: raw.event
      }));
      deliveries.push(...read.filter((delivery) => delivery.deliveredAt >= since));
      path = read.some((delivery) => delivery.deliveredAt < since) ? null : page.next;
    }
    return deliveries;
  };

  /** Asks GitHub to deliver one delivery of the App's webhook again. */
  const redeliverWebhook = async (deliveryId: string): Promise<void> => {
    await request<unknown>(`/app/hook/deliveries/${deliveryId}/attempts`, {
      method: 'POST',
      token: appToken()
    });
  };

  return { webhookDeliveries, redeliverWebhook };
};
