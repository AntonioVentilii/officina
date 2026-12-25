import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Client, type ClientBase } from 'pg';

const MIGRATIONS_DIR = join(import.meta.dir, '..', 'migrations');

/** The advisory lock every migrating process takes, so two booting at once apply each file once. */
const MIGRATION_LOCK = 4_242_001;

/**
 * Applies pending migrations in filename order, each in its own transaction, holding a session
 * lock so a second process waits and then finds them applied. Returns the applied names.
 */
export const migrate = async (client: ClientBase): Promise<string[]> => {
  await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK]);
  try {
    return await applyPending(client);
  } finally {
    await tidyUp(client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK]));
  }
};

/**
 * Waits for what a migration leaves behind to be tidied up. On a connection that broke it cannot be, and
 * need not: Postgres does both when the connection ends. The migration's own error is the one to read.
 */
const tidyUp = (query: Promise<unknown>): Promise<unknown> => query.catch(() => null);

const applyPending = async (client: ClientBase): Promise<string[]> => {
  await client.query(
    `create table if not exists schema_migrations (
       name text primary key,
       applied_at timestamptz not null default now()
     )`
  );
  const done = new Set(
    (await client.query<{ name: string }>('select name from schema_migrations')).rows.map(
      (row) => row.name
    )
  );
  const files = (await readdir(MIGRATIONS_DIR)).filter((file) => file.endsWith('.sql')).sort();

  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await Bun.file(join(MIGRATIONS_DIR, file)).text();
    await client.query('begin');
    try {
      await client.query(sql);
      await client.query('insert into schema_migrations (name) values ($1)', [file]);
      await client.query('commit');
    } catch (error) {
      await tidyUp(client.query('rollback'));
      throw new Error(`migration ${file} failed: ${(error as Error).message}`);
    }
    applied.push(file);
  }
  return applied;
};

if (import.meta.main) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const applied = await migrate(client);
    console.log(applied.length ? `applied: ${applied.join(', ')}` : 'up to date');
  } finally {
    await client.end();
  }
}
