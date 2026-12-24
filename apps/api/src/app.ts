import { claimDelivery, markDeliveryHandled, releaseDelivery } from '@officina/db';
import { parseWebhookEvent, verifyWebhookSignature } from '@officina/github';
import { Elysia } from 'elysia';
import type { Pool } from 'pg';
import { createBoardApi } from './api';
import type { BoardApiDependencies } from './api-dependencies';
import { createConnector } from './connector';
import type { Log } from './log';
import { createBoardServer } from './static';
import { handleWebhookAction, type ConfigReader, type WebhookOutcome } from './webhooks';

export interface AppDependencies {
  readonly pool: Pool;
  readonly webhookSecret: string;
  /** Needed to refresh project configs on push; without it config pushes are ignored. */
  readonly github?: ConfigReader;
  /** The board's API; without it only health and webhooks are served. */
  readonly board?: Omit<BoardApiDependencies, 'pool'>;
  /** The board's static build, served for every other path. */
  readonly boardDir?: string;
  /** The server's log; without it a config push that could not be applied leaves no trace. */
  readonly log?: Log;
}

/**
 * The largest request body the server reads. Bodies are read before anyone is authenticated (a
 * webhook before its signature is checked, the connector's OAuth endpoints, sign-in), so without a
 * cap a few large requests could exhaust memory. GitHub's webhook payloads are the largest that
 * arrive, and pushes and pull request events stay far below this.
 */
export const MAX_REQUEST_BYTES = 10 * 1024 * 1024;

/** A config push that changed nothing is said in the log: the old rules stay in force meanwhile. */
const logRefusedConfigs = (outcomes: readonly WebhookOutcome[], log: Log) => {
  for (const outcome of outcomes)
    if ('config' in outcome && outcome.config !== 'updated')
      log('project config not applied, keeping the last valid one', outcome);
};

export const createApp = ({
  pool,
  webhookSecret,
  github,
  board,
  boardDir,
  log = () => {}
}: AppDependencies) => {
  const serveBoard = boardDir ? createBoardServer(boardDir) : null;
  return (
    new Elysia({ serve: { maxRequestBodySize: MAX_REQUEST_BYTES } })
      // Registered before the routes so it covers all of them. An unexpected error's message can
      // quote a GitHub response body or a query, so it stays in the server log.
      .onError(({ code, error, request, set }) => {
        if (code !== 'UNKNOWN' && code !== 'INTERNAL_SERVER_ERROR') return;
        console.error(
          JSON.stringify({
            at: new Date().toISOString(),
            message: 'unhandled error',
            method: request.method,
            path: new URL(request.url).pathname,
            error: (error as Error).message,
            stack: String((error as Error).stack)
              .split('\n')
              .slice(0, 8)
              .join('\n')
          })
        );
        set.status = 500;
        return { error: 'internal' };
      })
      .use(board ? createBoardApi({ pool, ...board }) : new Elysia())
      .use(
        board
          ? createConnector({ pool, publicUrl: board.publicUrl, github: board.builds })
          : new Elysia()
      )
      .get('/health', () => ({ ok: true }))
      .post(
        '/github/webhook',
        async ({ request, set }) => {
          // The signature covers the exact bytes GitHub sent, so the body is read raw, never re-serialized.
          const raw = await request.text();
          const signature = request.headers.get('x-hub-signature-256');
          if (!verifyWebhookSignature(webhookSecret, raw, signature)) {
            set.status = 401;
            return { error: 'invalid_signature' };
          }
          const deliveryId = request.headers.get('x-github-delivery');
          const event = request.headers.get('x-github-event') ?? 'unknown';
          if (!deliveryId) {
            set.status = 400;
            return { error: 'missing_delivery_id' };
          }
          let payload: unknown;
          try {
            payload = JSON.parse(raw);
          } catch {
            set.status = 400;
            return { error: 'invalid_json' };
          }

          const claim = await claimDelivery(pool, deliveryId, event);
          if (!claim) return { status: 'duplicate' };
          try {
            const action = parseWebhookEvent(event, payload);
            const outcomes = action ? await handleWebhookAction(pool, action, github) : [];
            // Before the delivery is settled: GitHub does not send it again after that.
            logRefusedConfigs(outcomes, log);
            await markDeliveryHandled(pool, deliveryId, claim);
            return { status: action ? 'applied' : 'ignored', outcomes };
          } catch (error) {
            // Released so GitHub's redelivery of a delivery that failed mid-way is processed.
            await releaseDelivery(pool, deliveryId, claim);
            throw error;
          }
        },
        { parse: 'none' }
      )
      .get('/*', ({ request, set }) => {
        if (serveBoard) return serveBoard(new URL(request.url).pathname);
        set.status = 404;
        return { error: 'not found' };
      })
  );
};

export type App = ReturnType<typeof createApp>;
