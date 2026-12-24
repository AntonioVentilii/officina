/**
 * Runs the database tests. With `TEST_DATABASE_URL` set (CI's service container) they run against
 * it; otherwise against a throwaway Postgres container, removed afterwards.
 */
const SUITES = ['packages/db', 'packages/engine', 'apps/api'];
const name = `officina-test-${process.pid}`;

/** Runs a command for its exit code; what it prints on stdout is of no use here. */
const run = (cmd: string[]) => Bun.spawn(cmd, { stdout: 'ignore', stderr: 'inherit' }).exited;

const runSuites = (url: string) =>
  Bun.spawn(['bun', 'test', ...SUITES], {
    stdout: 'inherit',
    stderr: 'inherit',
    env: { ...process.env, TEST_DATABASE_URL: url }
  }).exited;

/** Up over TCP: while its init scripts run, the server answers on its own socket only. */
const isReady = async () =>
  (await run(['docker', 'exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'])) === 0;

const waitUntilReady = async () => {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await isReady()) return;
    await Bun.sleep(500);
  }
  throw new Error('postgres did not become ready');
};

const withContainer = async (): Promise<number> => {
  const started = await run([
    'docker',
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    // Docker picks a free port, so two checkouts can run their tests at once.
    '-p',
    '127.0.0.1::5432',
    'postgres:17-alpine'
  ]);
  if (started !== 0) throw new Error('docker could not start postgres');
  try {
    await waitUntilReady();
    const address = (await Bun.$`docker port ${name} 5432/tcp`.text()).trim();
    return await runSuites(`postgres://postgres@${address}/postgres`);
  } finally {
    await run(['docker', 'rm', '-f', name]);
  }
};

const given = process.env.TEST_DATABASE_URL;
process.exitCode = given ? await runSuites(given) : await withContainer();

export {};
