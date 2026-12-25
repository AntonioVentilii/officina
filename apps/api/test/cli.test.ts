import { describe, expect, test } from 'bun:test';
import { Pool } from 'pg';
import { decodeArgs } from '../src/cli';
import { runCommand } from '../src/cli-commands';
import { taskActionFor } from '../src/cli-decisions';
import { parseCommandLine } from '../src/cli-flags';
import { USAGE } from '../src/cli-usage';
import { TaskCommandError } from '../src/task-errors';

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

  test('a flag that is mistyped, or left without its value, is named with the usage', () => {
    for (const [args, flag] of [
      [['task', 'show', '--nmber', '3'], '--nmber'],
      [['task', 'show', '--number'], '--number']
    ] as const) {
      const parsing = () => parseCommandLine([...args]);
      expect(parsing).toThrow(TaskCommandError);
      expect(parsing).toThrow(flag);
      expect(parsing).toThrow(`\n\n${USAGE}`);
    }
  });

  test('a word that belongs to no flag is refused instead of dropped', () => {
    for (const [args, word] of [
      [['task', 'create', '--title', 'Rename', 'the', 'button'], 'the'],
      [['task', 'link', '--number', '1', '--after', '2', '3'], '3'],
      [['trial-role', '--run-id', 'x', '--run', 'false'], 'false'],
      [['members', 'list'], 'list']
    ] as const) {
      const parsing = () => parseCommandLine([...args]);
      expect(parsing).toThrow(TaskCommandError);
      expect(parsing).toThrow(`"${word}" belongs to no flag`);
    }
    const line = parseCommandLine([
      'task',
      'link',
      '--number',
      '1',
      '--after',
      '2',
      '--after',
      '3'
    ]);
    expect(line.positionals).toEqual(['task', 'link']);
    expect(line.values.after).toEqual(['2', '3']);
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

  test('registering a project names the flag that is missing', () => {
    const flags = { workspace: 'acme', repo: 'acme/shop', 'owner-email': 'you@acme.dev' };
    const pool = new Pool();
    expect(runCommand({ pool, flags }, ['add-project'])).rejects.toThrow('missing --owner-name');
  });
});
