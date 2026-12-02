import { describe, expect, test } from 'bun:test';
import { executeRun, measureSession, readSession, type SessionEvent } from '../src';
import { createFakePort, FAKE_USAGE, idle } from './fake-port';

let counter = 0;
const event = (type: string, fields: Record<string, unknown> = {}): SessionEvent => ({
  type,
  id: `sevt_m${++counter}`,
  ...fields
});
const request = (input: number, cacheRead: number, cacheWrite: number) =>
  event('span.model_request_end', {
    model_usage: {
      input_tokens: input,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
      output_tokens: 300
    }
  });

describe('measuring a session', () => {
  test("counts the requests of the session's agent and its largest prompt", () => {
    const thread = {
      id: 'sthr_p',
      parentId: null,
      agentName: 'officina-builder',
      usage: FAKE_USAGE
    };
    const events = [
      request(10, 0, 20_000),
      event('agent.tool_use', { name: 'read', input: { file_path: 'apps/api/src/board.ts' } }),
      request(10, 20_000, 3_000),
      request(10, 23_000, 5_000)
    ];

    expect(measureSession({ thread, events })).toEqual({
      agentName: 'officina-builder',
      usage: FAKE_USAGE,
      requests: 3,
      peakContext: 28_010
    });
  });

  test("reads a finished session's primary thread and its events", async () => {
    const agents = createFakePort(() => [
      request(4, 0, 18_000),
      request(4, 18_000, 2_000),
      idle('end_turn')
    ]);
    const { sessionId } = await executeRun(agents, {
      role: 'builder',
      brief: 'Build it.',
      session: {
        agentId: 'agent_1',
        agentVersion: 1,
        model: { id: 'claude-opus-5-5', effort: 'high' },
        environmentId: 'env_1',
        title: 'Officina trial #9 builder 1',
        metadata: {},
        repository: {
          url: 'https://github.com/o/r',
          token: 'tok',
          branch: 'main',
          commit: 'a'.repeat(40)
        },
        budgetCents: 200
      }
    });

    expect(measureSession(await readSession(agents, sessionId))).toEqual({
      agentName: 'fake',
      usage: FAKE_USAGE,
      requests: 2,
      peakContext: 20_004
    });
  });
});
