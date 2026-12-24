import { errorText } from '@officina/core';
import {
  purgeConnectorCredentials,
  purgeExpiredCredentials,
  purgeOldAccessEvents,
  purgeOldDeliveries
} from '@officina/db';
import type { Pool } from 'pg';
import type { Log } from './log';

/** Rows that are only kept for a while: how they go, and what the log says when they do or do not. */
interface Purge {
  /** Deletes them and returns what to log, or `null` when there was nothing to delete. */
  readonly run: (pool: Pool) => Promise<Record<string, unknown> | null>;
  readonly purged: string;
  readonly failed: string;
}

const rowsPurged = (rows: number) => (rows > 0 ? { rows } : null);

const PURGES: readonly Purge[] = [
  {
    run: async (pool) => {
      const rows = await purgeExpiredCredentials(pool);
      return rows.loginLinks + rows.sessions + rows.oauthStates > 0 ? rows : null;
    },
    purged: 'expired credentials purged',
    failed: 'credential purge failed'
  },
  {
    run: async (pool) => rowsPurged(await purgeOldAccessEvents(pool)),
    purged: 'access events older than a year purged',
    failed: 'access log purge failed'
  },
  {
    run: async (pool) => rowsPurged(await purgeConnectorCredentials(pool)),
    purged: 'expired connector credentials purged',
    failed: 'connector credential purge failed'
  },
  {
    run: async (pool) => rowsPurged(await purgeOldDeliveries(pool)),
    purged: 'old webhook deliveries purged',
    failed: 'webhook delivery purge failed'
  }
];

/** Expired credentials, old access events and webhook deliveries; one that fails holds up no other. */
export const purgeStaleRows = async (pool: Pool, log: Log) => {
  for (const { run, purged, failed } of PURGES) {
    const details = await run(pool).catch((error: unknown) => {
      log(failed, { error: errorText(error) });
      return null;
    });
    if (details) log(purged, details);
  }
};
