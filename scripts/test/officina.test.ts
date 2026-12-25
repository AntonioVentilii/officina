import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../..', import.meta.url).pathname;
let folder: string;

/** A `fly` that says which app it was given, in a folder put first on the path. */
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'officina-fly-'));
  await Bun.write(join(folder, 'fly'), '#!/bin/sh\necho "$4"\n');
  await chmod(join(folder, 'fly'), 0o755);
});

afterEach(async () => {
  await rm(folder, { recursive: true });
});

const appAsked = async (extra: Record<string, string> = {}) => {
  const { OFFICINA_APP: _, ...own } = process.env;
  const run = Bun.spawn(['bash', join(root, 'scripts/officina'), 'task', 'list'], {
    cwd: folder,
    env: { ...own, PATH: `${folder}:${own.PATH}`, ...extra }
  });
  return (await new Response(run.stdout).text()).trim();
};

test('a command goes to the app of `fly.toml`, or to the one asked for', async () => {
  const { app } = Bun.TOML.parse(await Bun.file(join(root, 'fly.toml')).text()) as { app: string };
  expect(await appAsked()).toBe(app);
  expect(await appAsked({ OFFICINA_APP: 'acme-officina' })).toBe('acme-officina');
});
