/** The throwaway Postgres container the development server runs on. */
const CONTAINER = 'officina-dev';

const PORT = 55_433;

const sh = async (cmd: string[]) => {
  const proc = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore' });
  return proc.exited;
};

export const startDatabase = async (): Promise<string> => {
  await sh(['docker', 'rm', '-f', CONTAINER]);
  const started = await sh([
    'docker',
    'run',
    '-d',
    '--rm',
    '--name',
    CONTAINER,
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    '-p',
    `${PORT}:5432`,
    'postgres:17-alpine'
  ]);
  if (started !== 0) throw new Error('could not start Postgres in Docker');
  for (let attempt = 0; attempt < 60; attempt++) {
    if ((await sh(['docker', 'exec', CONTAINER, 'pg_isready', '-U', 'postgres'])) === 0) break;
    await Bun.sleep(500);
  }
  await Bun.sleep(500);
  return `postgres://postgres@localhost:${PORT}/postgres`;
};
