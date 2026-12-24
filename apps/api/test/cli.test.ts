import { describe, expect, test } from 'bun:test';
import { Pool } from 'pg';
import { resetAndSeed } from '../../../packages/db/test/seed';
import { decodeArgs } from '../src/cli';
import { taskActionFor } from '../src/cli-decisions';

describe('cli arguments', () => {
  test('base64-encoded arguments arrive exactly as typed, spaces, quotes and accents included', () => {
    const typed = [
      'task',
      'create',
      '--title',
      'Replace "Wager"',
      '--request',
      "It's the rule: prediction, never bet. Città"
    ];
    const encoded = Buffer.from(JSON.stringify(typed)).toString('base64');
    expect(decodeArgs(['--b64', encoded])).toEqual(typed);
  });

  test('plain arguments pass through', () => {
    expect(decodeArgs(['task', 'list'])).toEqual(['task', 'list']);
  });

  test('--help prints the usage without a database, as scripts/officina asks with no arguments', async () => {
    const encoded = Buffer.from(JSON.stringify(['--help'])).toString('base64');
    const env = { ...process.env };
    delete env.DATABASE_URL;
    const run = Bun.spawn(['bun', `${import.meta.dir}/../src/cli.ts`, '--b64', encoded], {
      env,
      stdout: 'pipe',
      stderr: 'pipe'
    });
    expect(await run.exited).toBe(0);
    const usage = await new Response(run.stdout).text();
    expect(usage).toStartWith('usage');
    expect(usage).toContain('one-time sign-in link to the board, valid 30 minutes');
    expect(usage).toContain('the link is valid 7 days');
  });

  test('each task subcommand applies its decision, and hand-back is the lifecycle release', () => {
    expect(taskActionFor('hand-back', {})).toEqual({ type: 'release' });
    expect(taskActionFor('claim', {})).toEqual({ type: 'claim' });
    expect(taskActionFor('cancel', { reason: 'Not now.' })).toEqual({
      type: 'cancel',
      reason: 'Not now.'
    });
    expect(() => taskActionFor('changes', {})).toThrow('missing --note');
    expect(taskActionFor('force-model', { tier: 'opus' })).toEqual({
      type: 'force_model',
      tier: 'opus'
    });
    expect(taskActionFor('force-model', { tier: 'rule' })).toEqual({
      type: 'force_model',
      tier: null
    });
    expect(() => taskActionFor('force-model', { tier: 'gpt' })).toThrow(
      'the tier is one of haiku, sonnet, opus, rule'
    );
    expect(() => taskActionFor('force-model', {})).toThrow('missing --tier');
    expect(taskActionFor('constructor', {})).toBeNull();
    expect(taskActionFor('release', {})).toBeNull();
    expect(taskActionFor('list', {})).toBeNull();
  });

  test('an answer is words, or an option picked with the version it was read at', () => {
    expect(taskActionFor('answer', { text: 'Split it.' })).toEqual({
      type: 'answer',
      text: 'Split it.'
    });
    expect(taskActionFor('answer', { option: 'c', version: '7' })).toEqual({
      type: 'answer',
      text: '',
      option: 'c',
      version: 7
    });
    expect(() => taskActionFor('answer', { option: 'c' })).toThrow('missing --version');
    expect(() => taskActionFor('answer', { option: 'c', version: 'seven' })).toThrow('--version');
    expect(() => taskActionFor('answer', {})).toThrow('missing --text');
  });
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('the command line', () => {
  test('outlives a database connection that drops while it waits for something else', async () => {
    const pool = new Pool({ connectionString: url });
    await resetAndSeed(pool);
    // The Claude API the command waits on: it ends the command's idle connection, then refuses.
    const api = Bun.serve({
      port: 0,
      fetch: async () => {
        await pool.query(
          `select pg_terminate_backend(pid) from pg_stat_activity
           where datname = current_database() and application_name = 'cli-under-test'`
        );
        await Bun.sleep(300);
        return Response.json({ type: 'error', error: { message: 'refused' } }, { status: 400 });
      }
    });
    const database = new URL(url!);
    database.searchParams.set('application_name', 'cli-under-test');
    try {
      const command = Bun.spawn(['bun', 'apps/api/src/cli.ts', 'setup-agents'], {
        cwd: `${import.meta.dir}/../../..`,
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          PATH: process.env.PATH,
          DATABASE_URL: database.href,
          ANTHROPIC_API_KEY: 'test',
          ANTHROPIC_BASE_URL: api.url.href,
          ANTHROPIC_MODEL: 'pinned',
          ANTHROPIC_SONNET_MODEL: 'pinned',
          ANTHROPIC_HAIKU_MODEL: 'pinned'
        }
      });
      const said = await new Response(command.stderr).text();
      expect(said).toContain('database connection lost');
      // It went on to the API's own answer.
      expect(said).toContain('refused');
    } finally {
      await api.stop(true);
      await pool.end();
    }
  }, 60_000);
});
