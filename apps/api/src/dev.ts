import { join } from 'node:path';
import {
  appendRunEvent,
  createLoginLink,
  listRunningDemoRuns,
  migrate,
  resetDemoSchema
} from '@officina/db';
import { Pool } from 'pg';
import { createApp } from './app';
import { startDatabase } from './dev/database';
import { SCRIPT } from './dev/fixtures';
import { seedDemo } from './dev/seed';
import { signInUrl } from './people';
import { startRealtime } from './realtime';

/**
 * Local board development: a throwaway Postgres with a demo workshop in every stage, the API on
 * :8080 and simulated agents that keep working, so the board can be seen live without real runs.
 *
 *   bun run dev          # this server
 *   bun run dev:board    # the board with hot reload on :5173, proxied to this server
 */
/** Keeps the running sessions busy, a step every second or so. */
const simulate = (pool: Pool) => {
  let step = 0;
  return setInterval(async () => {
    for (const runId of await listRunningDemoRuns(pool)) {
      const [type, payload] = SCRIPT[(step + runId.charCodeAt(0)) % SCRIPT.length]!;
      await appendRunEvent(pool, runId, type, payload);
    }
    step++;
  }, 1400);
};

if (import.meta.main) {
  const url = process.env.DEV_DATABASE_URL ?? (await startDatabase());
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url))
    throw new Error('dev only resets a local database');
  const pool = new Pool({ connectionString: url });
  await resetDemoSchema(pool);
  const client = await pool.connect();
  try {
    await migrate(client);
  } finally {
    client.release();
  }
  const { ownerId } = await seedDemo(pool);
  const realtime = await startRealtime({ connectionString: url, pool, log: console.log });
  const boardUrl = process.env.BOARD_URL ?? 'http://localhost:5173';
  createApp({
    pool,
    webhookSecret: 'dev-'.repeat(10),
    board: { publicUrl: boardUrl, consoleWorkspace: 'wrkspc_demo', realtime },
    boardDir: join(import.meta.dir, '..', '..', 'board', 'build')
  }).listen({ port: 8080, hostname: '127.0.0.1' });
  simulate(pool);
  const token = await createLoginLink(pool, ownerId, 24 * 60 * 60 * 1000);
  console.log(
    `\nOfficina dev API on http://localhost:8080 with a demo workshop.\nSign in: ${signInUrl(boardUrl, token)}\n`
  );
}
