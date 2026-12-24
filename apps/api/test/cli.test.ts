import { describe, expect, test } from 'bun:test';
import { INPUT_LIMITS } from '@officina/core';
import { Pool } from 'pg';
import { decodeArgs } from '../src/cli';
import { runCommand } from '../src/cli-commands';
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

  test('a note, a reason and an answer are held to the limits the board does, and trimmed', () => {
    for (const [subcommand, flag, limit] of [
      ['changes', 'note', INPUT_LIMITS.note],
      ['decline', 'reason', INPUT_LIMITS.reason],
      ['cancel', 'reason', INPUT_LIMITS.reason],
      ['answer', 'text', INPUT_LIMITS.answer]
    ] as const) {
      const action = (value: string) => () => taskActionFor(subcommand, { [flag]: value });
      expect(action('x'.repeat(limit + 1))).toThrow(`--${flag}: `);
      expect(action(' Use Send. ')()).toMatchObject({ [flag]: 'Use Send.' });
    }
    expect(() => taskActionFor('changes', { note: '   ' })).toThrow('--note: ');
    expect(() => taskActionFor('cancel', { reason: '   ' })).toThrow('--reason: ');
  });

  test("a new project's owner has a name held to the limit every member's is", async () => {
    const flags = { workspace: 'Acme', repo: 'acme/app', 'owner-email': 'a@example.com' };
    const long = 'x'.repeat(INPUT_LIMITS.memberName + 1);
    await expect(
      runCommand({ pool: new Pool(), flags: { ...flags, 'owner-name': long } }, ['add-project'])
    ).rejects.toThrow('--owner-name: ');
  });
});
