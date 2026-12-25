import { describe, expect, test } from 'bun:test';
import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import type { BetaManagedAgentsStreamSessionEvents } from '@anthropic-ai/sdk/resources/beta/sessions/events';
import type { BetaManagedAgentsSessionUsage } from '@anthropic-ai/sdk/resources/beta/sessions/sessions';
import { createSdkPort, portEvents } from '../src/sdk';

const RUNNING = {
  type: 'session.status_running',
  id: 'sevt_1',
  processed_at: '2026-11-13T10:00:00Z'
} satisfies BetaManagedAgentsStreamSessionEvents;
const PREVIEW = {
  type: 'event_delta',
  event_id: 'sevt_2',
  delta: { type: 'content_delta', content: { type: 'text', text: 'Hel' } }
} satisfies BetaManagedAgentsStreamSessionEvents;
const TOOL_USE = {
  type: 'agent.custom_tool_use',
  id: 'sevt_2',
  name: 'submit_result',
  input: { result: { summary: 'done' } },
  processed_at: '2026-11-13T10:00:01Z'
} satisfies BetaManagedAgentsStreamSessionEvents;

/** The SDK's stream as `openStream` receives it, with the events above. */
async function* stream(): AsyncGenerator<BetaManagedAgentsStreamSessionEvents> {
  yield* [RUNNING, PREVIEW, TOOL_USE];
}

describe('the SDK port', () => {
  test('streams each session event with every field, and no previews', async () => {
    const events = [];
    for await (const event of portEvents(stream())) events.push(event);
    expect(events).toEqual([RUNNING, TOOL_USE]);
  });

  /**
   * A real Anthropic client whose requests never leave the test: its `fetch` records each one and
   * answers with fixed ids.
   */
  const fakeClient = (usage?: BetaManagedAgentsSessionUsage) => {
    const calls: { method: string; path: string; body: unknown }[] = [];
    const answers: Record<string, unknown> = {
      'POST /v1/sessions': { id: 'sesn_1' },
      'GET /v1/sessions/sesn_1': { id: 'sesn_1', usage },
      'GET /v1/sessions/sesn_1/events': { data: [RUNNING, TOOL_USE], next_page: null },
      'GET /v1/sessions/sesn_1/threads': {
        data: [
          {
            id: 'sthr_p',
            type: 'session_thread',
            parent_thread_id: null,
            agent: { type: 'agent', id: 'agent_builder', name: 'officina-builder' },
            usage: {
              list_cost: { amount: '95', currency: 'USD' },
              input_tokens: 12,
              output_tokens: 9_000
            }
          },
          {
            id: 'sthr_a',
            type: 'session_thread',
            parent_thread_id: 'sthr_p',
            agent: { type: 'advisor', model: 'claude-opus-5-5' },
            usage: null
          }
        ],
        next_page: null
      },
      'GET /v1/sessions/sesn_1/threads/sthr_p/events': { data: [TOOL_USE], next_page: null },
      'POST /v1/environments': { id: 'env_1' },
      'POST /v1/sessions/sesn_1/events': { data: [] },
      'GET /v1/environments': {
        data: [
          { id: 'env_shop', name: 'officina-shop' },
          { id: 'env_farm', name: 'officina-farm' }
        ],
        next_page: null
      },
      'GET /v1/models': {
        data: [{ id: 'claude-opus-5-5', type: 'model', created_at: '2026-09-01T00:00:00Z' }],
        has_more: false
      },
      'POST /v1/environments/env_1': { id: 'env_1' },
      'POST /v1/agents': { id: 'agent_builder', version: 1 },
      'POST /v1/agents/agent_spec': { id: 'agent_spec', version: 3 },
      'GET /v1/agents': {
        data: [
          { id: 'agent_spec', name: 'officina-spec', version: 2, metadata: {} },
          {
            id: 'agent_trial',
            name: 'officina-trial-builder',
            version: 4,
            metadata: { officina_definition_hash: 'h1' }
          }
        ],
        next_page: null
      }
    };
    const fetch: NonNullable<ClientOptions['fetch']> = async (input, init) => {
      const method = init?.method ?? 'GET';
      const path = new URL(input.toString()).pathname;
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      const answer = answers[`${method} ${path}`];
      return answer === undefined
        ? Response.json({ error: 'not found' }, { status: 404 })
        : Response.json(answer);
    };
    // The board's tests install a jsdom window in the same run, which the SDK takes for a browser.
    const client = new Anthropic({
      apiKey: 'test-key',
      fetch,
      maxRetries: 0,
      dangerouslyAllowBrowser: true
    });
    return { port: createSdkPort(client), calls };
  };

  test('creates a session on the agent version at the chosen model, the repository branch and a budget in cents', async () => {
    const { port, calls } = fakeClient();
    expect(
      await port.createSession({
        agentId: 'agent_builder',
        agentVersion: 3,
        model: { id: 'claude-sonnet-5-5', effort: 'medium' },
        environmentId: 'env_1',
        title: 'Officina #7 builder',
        metadata: { task_id: 't1', run_id: 'r1', role: 'builder' },
        repository: {
          url: 'https://github.com/ViciApp/vici-app',
          token: 'ghs_token',
          branch: 'officina/task-7'
        },
        budgetCents: 300
      })
    ).toEqual({ id: 'sesn_1' });
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/v1/sessions',
        body: {
          // The model replaces the agent's for this session only, effort included.
          agent: {
            type: 'agent_with_overrides',
            id: 'agent_builder',
            version: 3,
            model: { id: 'claude-sonnet-5-5', effort: 'medium' }
          },
          environment_id: 'env_1',
          title: 'Officina #7 builder',
          metadata: { task_id: 't1', run_id: 'r1', role: 'builder' },
          resources: [
            {
              type: 'github_repository',
              url: 'https://github.com/ViciApp/vici-app',
              authorization_token: 'ghs_token',
              checkout: { type: 'branch', name: 'officina/task-7' }
            }
          ],
          // The amount is in the currency's minor units: 300 is three dollars.
          budget: { type: 'limit', max_list_cost: { amount: '300', currency: 'USD' } }
        }
      }
    ]);
  });

  test('sends the brief, the answer to a result and an interrupt as the session takes them', async () => {
    const { port, calls } = fakeClient();
    await port.send('sesn_1', [
      { type: 'user.message', text: 'Build it.' },
      { type: 'user.custom_tool_result', toolUseId: 'sevt_2', text: 'Too short.', isError: true },
      { type: 'user.custom_tool_result', toolUseId: 'sevt_3', text: 'Accepted.', isError: false },
      { type: 'user.interrupt' }
    ]);
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/v1/sessions/sesn_1/events',
        body: {
          events: [
            { type: 'user.message', content: [{ type: 'text', text: 'Build it.' }] },
            {
              type: 'user.custom_tool_result',
              custom_tool_use_id: 'sevt_2',
              content: [{ type: 'text', text: 'Too short.' }],
              is_error: true
            },
            {
              type: 'user.custom_tool_result',
              custom_tool_use_id: 'sevt_3',
              content: [{ type: 'text', text: 'Accepted.' }],
              is_error: false
            },
            { type: 'user.interrupt' }
          ]
        }
      }
    ]);
  });

  test("finds a project's environment by its own name, and lists each model with its date", async () => {
    const { port } = fakeClient();
    expect(await port.findEnvironmentByName('officina-farm')).toEqual({ id: 'env_farm' });
    expect(await port.findEnvironmentByName('officina-nowhere')).toBeNull();
    expect(await port.listModels()).toEqual([
      { id: 'claude-opus-5-5', createdAt: '2026-09-01T00:00:00Z' }
    ]);
  });

  test('a trial session checks out the commit it replays instead of the branch head', async () => {
    const { port, calls } = fakeClient();
    await port.createSession({
      agentId: 'agent_trial',
      agentVersion: 1,
      model: { id: 'claude-opus-5-5', effort: 'high' },
      environmentId: 'env_1',
      title: 'Officina trial #9 builder 1',
      metadata: {},
      repository: {
        url: 'https://github.com/AntonioVentilii/officina',
        token: 'ghs_token',
        branch: 'main',
        commit: '1febbe1b1c1435302abfb8035b985ec901e65be3'
      },
      budgetCents: 200
    });
    expect(calls[0]!.body).toMatchObject({
      resources: [{ checkout: { type: 'commit', sha: '1febbe1b1c1435302abfb8035b985ec901e65be3' } }]
    });
  });

  test("lists a session's threads with each one's cost and tokens, an advisor named by its model", async () => {
    const { port } = fakeClient();
    expect(await port.sessionThreads('sesn_1')).toEqual([
      {
        id: 'sthr_p',
        parentId: null,
        agentName: 'officina-builder',
        usage: { costCents: 95, tokens: { input: 12, output: 9_000, cacheRead: 0, cacheWrite: 0 } }
      },
      {
        id: 'sthr_a',
        parentId: 'sthr_p',
        agentName: 'claude-opus-5-5',
        usage: { costCents: null, tokens: null }
      }
    ]);
  });

  test("reads one thread's own events", async () => {
    const { port, calls } = fakeClient();
    const events = [];
    for await (const event of port.threadEvents('sesn_1', 'sthr_p')) events.push(event);
    expect(events).toEqual([TOOL_USE]);
    expect(calls).toMatchObject([
      { method: 'GET', path: '/v1/sessions/sesn_1/threads/sthr_p/events' }
    ]);
  });

  test('writes every agent with its definition hash and no roster, clearing one an earlier version had', async () => {
    const { port, calls } = fakeClient();
    const agent = {
      name: 'officina-builder',
      model: { id: 'claude-opus-5-5', effort: 'high' as const },
      system: 'prompt',
      tools: [],
      hash: 'h2'
    };
    expect(await port.createAgent(agent)).toEqual({ id: 'agent_builder', version: 1 });
    await port.updateAgent('agent_spec', { ...agent, name: 'officina-spec' });
    expect(calls.map((call) => [call.method, call.path])).toEqual([
      ['POST', '/v1/agents'],
      ['POST', '/v1/agents/agent_spec']
    ]);
    for (const call of calls) {
      expect(call.body).toMatchObject({
        metadata: { officina_definition_hash: 'h2' },
        multiagent: null
      });
    }
  });

  test('finds an agent by name with its latest version and the hash it was written from', async () => {
    const { port } = fakeClient();
    expect(await port.findAgentByName('officina-trial-builder')).toEqual({
      id: 'agent_trial',
      version: 4,
      hash: 'h1'
    });
    expect(await port.findAgentByName('officina-spec')).toEqual({
      id: 'agent_spec',
      version: 2,
      hash: null
    });
    expect(await port.findAgentByName('officina-learner')).toBeNull();
  });

  test("reads a session's history of events, each with every field", async () => {
    const { port, calls } = fakeClient();
    const events = [];
    for await (const event of port.listEvents('sesn_1')) events.push(event);
    expect(events).toEqual([RUNNING, TOOL_USE]);
    expect(calls).toMatchObject([{ method: 'GET', path: '/v1/sessions/sesn_1/events' }]);
  });

  test("reads a session's cost in cents and its tokens in one call, cache writes of both lifetimes as one", async () => {
    const used = fakeClient({
      list_cost: { amount: '556', currency: 'USD' },
      input_tokens: 164,
      output_tokens: 72_500,
      cache_read_input_tokens: 13_700_000,
      cache_creation: { ephemeral_5m_input_tokens: 260_000, ephemeral_1h_input_tokens: 9_000 }
    });
    expect(await used.port.sessionUsage('sesn_1')).toEqual({
      costCents: 556,
      tokens: { input: 164, output: 72_500, cacheRead: 13_700_000, cacheWrite: 269_000 }
    });
    expect(used.calls).toEqual([{ method: 'GET', path: '/v1/sessions/sesn_1', body: undefined }]);
  });

  test('a session with no list cost yet has no cost, and one with no usage no tokens either', async () => {
    expect(await fakeClient({ output_tokens: 10 }).port.sessionUsage('sesn_1')).toEqual({
      costCents: null,
      tokens: { input: 0, output: 10, cacheRead: 0, cacheWrite: 0 }
    });
    expect(await fakeClient().port.sessionUsage('sesn_1')).toEqual({
      costCents: null,
      tokens: null
    });
  });

  test('an environment reaches package registries and the allowed hosts, and no MCP server', async () => {
    const { port, calls } = fakeClient();
    const environment = { name: 'officina-vici-app', allowedHosts: ['api.vici.example'] };
    expect(await port.createEnvironment(environment)).toEqual({ id: 'env_1' });
    await port.updateEnvironment('env_1', environment);
    const config = {
      type: 'cloud',
      networking: {
        type: 'limited',
        allow_package_managers: true,
        allow_mcp_servers: false,
        allowed_hosts: ['api.vici.example']
      }
    };
    expect(calls).toEqual([
      { method: 'POST', path: '/v1/environments', body: { name: 'officina-vici-app', config } },
      { method: 'POST', path: '/v1/environments/env_1', body: { config } }
    ]);
  });
});
