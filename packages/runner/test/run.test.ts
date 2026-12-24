import { describe, expect, test } from 'bun:test';
import { ERROR_TEXT_MAX, NO_USAGE, type RunUsage } from '@officina/core';
import {
  describeOutcome,
  executeRun,
  MAX_STREAM_REOPENS,
  unfinishedOutcomeSchema,
  type ManagedAgentsPort,
  type OutboundEvent,
  type RunOutcome,
  type SessionRequest
} from '../src';
import {
  createFakePort,
  DROP,
  FAKE_USAGE,
  idle,
  lostStream,
  whileClosed,
  running,
  sessionError,
  terminated,
  toolUse,
  type ScriptItem
} from './fake-port';

const session: SessionRequest = {
  agentId: 'agent_1',
  agentVersion: 3,
  model: { id: 'claude-haiku-5-5', effort: 'low' },
  environmentId: 'env_1',
  title: 'Officina #1 reviewer_spec',
  metadata: { task_id: 't1' },
  repository: { url: 'https://github.com/o/r', token: 'tok', branch: 'officina/task-1' },
  budgetCents: 500
};

const approve = { outcome: 'approve', summary: 'Checked the diff against the spec.' } as const;

type Validate = Parameters<typeof executeRun>[1]['validate'];

const run = (
  script: readonly ScriptItem[],
  options: {
    readonly usage?: RunUsage;
    readonly validate?: Validate;
    readonly deadlineMs?: number;
  } = {}
) => {
  const port = createFakePort(() => script, options.usage);
  return {
    port,
    report: executeRun(port, {
      role: 'reviewer_spec',
      session,
      brief: 'Review it.',
      validate: options.validate,
      ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs })
    })
  };
};

const toolResults = (sent: { events: readonly OutboundEvent[] }[]) =>
  sent.flatMap((batch) => batch.events).filter((event) => event.type === 'user.custom_tool_result');

const hang = () => new Promise<void>(() => {});

describe('executeRun', () => {
  test('opens the stream before sending the brief, accepts a valid result and reports what it used', async () => {
    const { port, report } = run([
      running(),
      toolUse(approve),
      idle('requires_action'),
      idle('end_turn')
    ]);
    expect(await report).toEqual({
      sessionId: 'sesn_1',
      usage: FAKE_USAGE,
      outcome: { kind: 'result', output: approve }
    });
    expect(port.log.slice(0, 3)).toEqual([
      'create sesn_1',
      'stream sesn_1',
      'send sesn_1 user.message'
    ]);
    expect(toolResults(port.sent)).toMatchObject([{ isError: false }]);
  });

  test('returns contract errors to the agent and accepts a corrected result', async () => {
    const { port, report } = run([
      toolUse({ outcome: 'approve' }),
      idle('requires_action'),
      toolUse(approve),
      idle('end_turn')
    ]);
    expect((await report).outcome.kind).toBe('result');
    const results = toolResults(port.sent);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ isError: true });
    expect((results[0] as { text: string }).text).toContain('summary');
  });

  test("returns the project's problems with a result to the agent and accepts a fixed one", async () => {
    const checked: unknown[] = [];
    const vague = { outcome: 'approve', summary: 'Looks fine.' } as const;
    const { port, report } = run(
      [
        toolUse({ outcome: 'approve' }),
        toolUse(vague),
        idle('requires_action'),
        toolUse(approve),
        idle('end_turn')
      ],
      {
        validate: async (output) => {
          checked.push(output);
          const specific = 'summary' in output && output.summary === approve.summary;
          return specific ? [] : ['summary: name the spec items checked'];
        }
      }
    );
    expect((await report).outcome).toEqual({ kind: 'result', output: approve });
    // Only a result that meets the contract reaches the project's checks.
    expect(checked).toEqual([vague, approve]);
    expect(toolResults(port.sent)).toMatchObject([
      { isError: true },
      { isError: true, text: 'Result rejected:\n- summary: name the spec items checked' },
      { isError: false, text: 'Result accepted. Stop here.' }
    ]);
  });

  test("three results the project's checks refuse end the run with their problems", async () => {
    const { port, report } = run(
      [toolUse(approve), toolUse(approve), toolUse(approve), idle('end_turn')],
      { validate: () => ['summary: name the spec items checked'] }
    );
    expect((await report).outcome).toEqual({
      kind: 'invalid_result',
      errors: ['summary: name the spec items checked']
    });
    expect(port.sent.at(-1)!.events).toEqual([{ type: 'user.interrupt' }]);
  });

  test('interrupts after three invalid results', async () => {
    const invalid = { outcome: 'maybe' };
    const { port, report } = run([
      toolUse(invalid),
      toolUse(invalid),
      toolUse(invalid),
      idle('end_turn')
    ]);
    expect((await report).outcome.kind).toBe('invalid_result');
    expect(port.sent.at(-1)!.events).toEqual([{ type: 'user.interrupt' }]);
  });

  test('an accepted result stands whatever the agent submits after it', async () => {
    const { port, report } = run([
      toolUse(approve),
      idle('requires_action'),
      toolUse({ outcome: 'approve', summary: 'A different, valid result.' }),
      toolUse({ outcome: 'approve' }),
      toolUse({ outcome: 'approve' }),
      toolUse({ outcome: 'approve' }),
      idle('requires_action'),
      idle('end_turn')
    ]);
    // Neither the valid replacement nor three invalid submissions (which once ended the run as
    // invalid_result) change the accepted output.
    expect((await report).outcome).toEqual({ kind: 'result', output: approve });
    const refused = { isError: true, text: 'A result was already accepted. Stop here.' };
    expect(toolResults(port.sent)).toMatchObject([
      { isError: false },
      refused,
      refused,
      refused,
      refused
    ]);
  });

  test('rejects unknown tools and reports a run without a result', async () => {
    const { port, report } = run([
      toolUse({}, 'deploy'),
      idle('requires_action'),
      idle('end_turn')
    ]);
    expect((await report).outcome).toEqual({ kind: 'no_result' });
    expect(toolResults(port.sent)).toMatchObject([{ isError: true }]);
  });

  test('maps retries, budget and termination to failures without a result', async () => {
    expect((await run([idle('retries_exhausted')]).report).outcome.kind).toBe('failed');
    expect((await run([idle('budget_reached')]).report).outcome).toEqual({
      kind: 'budget_reached'
    });
    expect((await run([terminated()]).report).outcome).toEqual({ kind: 'no_result' });
  });

  test('a result submitted before the budget pause still counts', async () => {
    const { report } = run([toolUse(approve), idle('budget_reached')], { usage: NO_USAGE });
    expect(await report).toMatchObject({ usage: NO_USAGE, outcome: { kind: 'result' } });
  });

  test('a stream that closes while the session works is opened again, and its result counts', async () => {
    const { port, report } = run([
      running(),
      DROP,
      toolUse(approve),
      idle('requires_action'),
      idle('end_turn')
    ]);
    expect((await report).outcome).toEqual({ kind: 'result', output: approve });
    // Opened again before the history is read, so nothing sent in between is missed.
    expect(port.log.filter((line) => !line.startsWith('send'))).toEqual([
      'create sesn_1',
      'stream sesn_1',
      'stream sesn_1',
      'history sesn_1'
    ]);
  });

  test('every stream opened is closed, also one whose history already held the end', async () => {
    const port = createFakePort(() => [
      running(),
      toolUse(approve),
      DROP,
      whileClosed(idle('end_turn'))
    ]);
    let open = 0;
    const report = await executeRun(
      {
        ...port,
        openStream: async (sessionId) => {
          const events = (await port.openStream(sessionId))[Symbol.asyncIterator]();
          let closed = false;
          open++;
          return {
            [Symbol.asyncIterator]: () => ({
              next: () => events.next(),
              return: async () => {
                if (!closed) open--;
                closed = true;
                return { done: true, value: undefined };
              }
            })
          };
        }
      },
      { role: 'reviewer_spec', session, brief: 'Review it.' }
    );
    expect(report.outcome).toEqual({ kind: 'result', output: approve });
    // The first ended by itself, which a reader does not close again.
    expect(open).toBe(1);
  });

  test('a result the session sent while the stream was closed is read from the history, once', async () => {
    const port = createFakePort(() => [
      running(),
      DROP,
      whileClosed(toolUse(approve)),
      idle('requires_action'),
      idle('end_turn')
    ]);
    const seen: string[] = [];
    const report = await executeRun(port, {
      role: 'reviewer_spec',
      session,
      brief: 'Review it.',
      onEvent: (event) => {
        seen.push(event.type);
      }
    });
    expect(report.outcome).toEqual({ kind: 'result', output: approve });
    expect(seen.filter((type) => type === 'agent.custom_tool_use')).toHaveLength(1);
  });

  test('each event reaches the run once, though the history repeats what the stream sent', async () => {
    const port = createFakePort(() => [running(), DROP, idle('end_turn')]);
    const seen: string[] = [];
    await executeRun(port, {
      role: 'reviewer_spec',
      session,
      brief: 'Review it.',
      onEvent: (event) => {
        seen.push(event.type);
      }
    });
    expect(seen).toEqual(['session.status_running', 'session.status_idle']);
  });

  test('a stream that fails with its connection is opened again, and its result counts', async () => {
    const { port, report } = run([
      running(),
      async () => {
        throw new Error('ECONNRESET');
      },
      whileClosed(toolUse(approve)),
      idle('requires_action'),
      idle('end_turn')
    ]);
    expect((await report).outcome).toEqual({ kind: 'result', output: approve });
    expect(port.sent.flatMap((send) => send.events)).not.toContainEqual({ type: 'user.interrupt' });
  });

  test('a stream that fails every time ends the run with its error, its session interrupted', async () => {
    const { port, report } = run([running(), ...lostStream('ECONNRESET')]);
    await expect(report).rejects.toThrow('ECONNRESET');
    expect(port.log.filter((line) => line === 'stream sesn_1')).toHaveLength(
      MAX_STREAM_REOPENS + 1
    );
    expect(port.sent.at(-1)!.events).toEqual([{ type: 'user.interrupt' }]);
  });

  test('a result accepted stands when every stream after it fails', async () => {
    const { port, report } = run([running(), toolUse(approve), ...lostStream('ECONNRESET')]);
    expect((await report).outcome).toEqual({ kind: 'result', output: approve });
    expect(port.sent.at(-1)!.events).toEqual([{ type: 'user.interrupt' }]);
  });

  /** The fake port, which cannot send `type`. */
  const without = (port: ManagedAgentsPort, type: OutboundEvent['type']): ManagedAgentsPort => ({
    ...port,
    send: async (sessionId, events) => {
      if (events.some((event) => event.type === type)) throw new Error('unreachable');
      await port.send(sessionId, events);
    }
  });
  const input = { role: 'reviewer_spec', session, brief: 'Review it.' } as const;

  test('a result accepted stands when the session cannot be told so', async () => {
    const port = createFakePort(() => [running(), toolUse(approve), idle('end_turn')]);
    const report = await executeRun(without(port, 'user.custom_tool_result'), input);
    expect(report.outcome).toEqual({ kind: 'result', output: approve });
    expect(port.sent.at(-1)!.events).toEqual([{ type: 'user.interrupt' }]);
  });

  test('why the last result was refused stays when the session cannot be interrupted', async () => {
    const port = createFakePort(() => [toolUse({}), toolUse({}), toolUse({}), idle('end_turn')]);
    const report = await executeRun(without(port, 'user.interrupt'), input);
    expect(report.outcome.kind).toBe('invalid_result');
  });

  test('the stream is closed when the brief cannot be sent', async () => {
    let closed = false;
    const events = {
      next: () => new Promise<never>(() => {}),
      return: async () => {
        closed = true;
        return { done: true as const, value: undefined };
      }
    };
    const port: ManagedAgentsPort = {
      ...without(
        createFakePort(() => []),
        'user.message'
      ),
      openStream: async () => ({ [Symbol.asyncIterator]: () => events })
    };
    await expect(executeRun(port, input)).rejects.toThrow('unreachable');
    expect(closed).toBe(true);
  });

  test('a stream that keeps closing before the session stops is given up on, without a result', async () => {
    const { port, report } = run([running()]);
    expect((await report).outcome).toEqual({ kind: 'no_result' });
    expect(port.log.filter((line) => line === 'stream sesn_1')).toHaveLength(
      MAX_STREAM_REOPENS + 1
    );
    // Nobody listens any more: the session is stopped rather than left to spend on its own.
    expect(port.sent.at(-1)!.events).toEqual([{ type: 'user.interrupt' }]);
  });

  test('whatever throws once the session exists, it is interrupted and what it used is heard', async () => {
    const thrown = async () => {
      throw new Error('502');
    };
    const failing: Partial<Parameters<typeof executeRun>[1]>[] = [
      { onSessionCreated: thrown },
      { onEvent: thrown },
      { validate: thrown }
    ];
    for (const input of failing) {
      const port = createFakePort(() => [toolUse(approve), idle('end_turn')]);
      const used: RunUsage[] = [];
      const onUsage = (usage: RunUsage) => used.push(usage);
      await expect(
        executeRun(port, { role: 'reviewer_spec', session, brief: 'Review it.', ...input, onUsage })
      ).rejects.toThrow('502');
      expect(port.sent.at(-1)!.events).toEqual([{ type: 'user.interrupt' }]);
      expect(used).toEqual([FAKE_USAGE]);
    }
  });

  test('a stream that stops sending events past the deadline interrupts the session and fails', async () => {
    const { port, report } = run([running(), hang], { deadlineMs: 20 });
    expect((await report).outcome).toEqual({
      kind: 'failed',
      reason: 'the session ran past its deadline and was interrupted'
    });
    expect(port.sent.at(-1)!.events).toEqual([{ type: 'user.interrupt' }]);
  });

  test('a result accepted before the stream hangs still stands at the deadline', async () => {
    const { port, report } = run([toolUse(approve), hang], { deadlineMs: 20 });
    expect((await report).outcome).toEqual({ kind: 'result', output: approve });
    expect(port.sent.at(-1)!.events).toEqual([{ type: 'user.interrupt' }]);
  });
});

const unfinished = (outcome: RunOutcome) => {
  if (outcome.kind === 'result') throw new Error('expected a run without a result');
  return outcome;
};

describe('a session that reports an error before it stops', () => {
  const spendLimit =
    'You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.';

  test('the spend limit fails the run with its message, and says when access returns and where the limit is raised', async () => {
    const { outcome } = await run([
      running(),
      sessionError('billing_error', spendLimit, 'retrying'),
      sessionError('billing_error', spendLimit),
      idle('retries_exhausted')
    ]).report;
    expect(outcome).toEqual({
      kind: 'failed',
      reason: 'the session exhausted its retries',
      error: { type: 'billing_error', message: spendLimit }
    });
    expect(describeOutcome(unfinished(outcome))).toBe(
      'the Anthropic workspace reached its API spend limit, so retrying will not help until access ' +
        'returns on 2026-12-01 at 00:00 UTC or the limit is raised in the Anthropic Console; the ' +
        `session exhausted its retries after this error (billing_error): "${spendLimit}"`
    );
  });

  test('a spend limit without a date only says the limit must be raised', async () => {
    const message = 'You have reached your specified workspace API usage limits.';
    const { outcome } = await run([
      sessionError('billing_error', message),
      idle('retries_exhausted')
    ]).report;
    expect(describeOutcome(unfinished(outcome))).toStartWith(
      'the Anthropic workspace reached its API spend limit, so retrying will not help until the ' +
        'limit is raised in the Anthropic Console;'
    );
  });

  test('any other error is carried in the words of the session', async () => {
    const { outcome } = await run([
      sessionError('model_overloaded_error', 'Overloaded'),
      idle('retries_exhausted')
    ]).report;
    expect(describeOutcome(unfinished(outcome))).toBe(
      'the session exhausted its retries after this error (model_overloaded_error): "Overloaded"'
    );
  });

  test('the message is clipped to the length every run result keeps of an error', async () => {
    const { outcome } = await run([
      sessionError('unknown_error', 'x'.repeat(ERROR_TEXT_MAX + 40)),
      idle('retries_exhausted')
    ]).report;
    expect(outcome).toMatchObject({
      error: { message: `${'x'.repeat(ERROR_TEXT_MAX)} … (40 more characters)` }
    });
  });

  test('a session terminated after an error fails with it instead of reporting no result', async () => {
    const { outcome } = await run([sessionError('unknown_error', 'Sandbox lost'), terminated()])
      .report;
    expect(outcome).toEqual({
      kind: 'failed',
      reason: 'the session was terminated',
      error: { type: 'unknown_error', message: 'Sandbox lost' }
    });
  });

  test('an error the session recovered from does not fail a result or a finished turn', async () => {
    const recovered = sessionError('model_overloaded_error', 'Overloaded', 'retrying');
    expect((await run([recovered, toolUse(approve), idle('end_turn')]).report).outcome).toEqual({
      kind: 'result',
      output: approve
    });
    expect((await run([recovered, idle('end_turn')]).report).outcome).toEqual({
      kind: 'no_result'
    });
  });

  test('a recorded failure reads back with its error, and one recorded before errors were kept still reads', () => {
    const error = { type: 'billing_error', message: spendLimit };
    expect(unfinishedOutcomeSchema.parse({ kind: 'failed', reason: 'r', error })).toEqual({
      kind: 'failed',
      reason: 'r',
      error
    });
    expect(unfinishedOutcomeSchema.parse({ kind: 'failed', reason: 'r' })).toEqual({
      kind: 'failed',
      reason: 'r'
    });
  });
});
