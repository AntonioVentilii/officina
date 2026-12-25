import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { anthropicAuthFrom, createAnthropicClient, parseFlyTokenResponse } from '../src';

const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ2aWNpOnZpY2ktb2ZmaWNpbmE6bTEifQ.c2ln';

const federation = {
  ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_1',
  ANTHROPIC_ORGANIZATION_ID: 'org_1',
  ANTHROPIC_SERVICE_ACCOUNT_ID: 'svac_1'
};

describe('anthropic credentials', () => {
  test('federation wins over an API key when its identifiers are complete', () => {
    expect(anthropicAuthFrom({ ...federation, ANTHROPIC_API_KEY: 'sk-test' })).toEqual({
      kind: 'federation',
      federation: { ruleId: 'fdrl_1', organizationId: 'org_1', serviceAccountId: 'svac_1' }
    });
  });

  test('the workspace is passed through when set', () => {
    const auth = anthropicAuthFrom({ ...federation, ANTHROPIC_WORKSPACE_ID: 'wrkspc_1' });
    expect(auth).toMatchObject({ federation: { workspaceId: 'wrkspc_1' } });
  });

  test('incomplete federation identifiers fall back to the API key', () => {
    expect(
      anthropicAuthFrom({
        ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_1',
        ANTHROPIC_API_KEY: 'sk-test'
      })
    ).toEqual({ kind: 'api_key', apiKey: 'sk-test' });
  });

  test('no credentials at all is null, so the engine stays off', () => {
    expect(anthropicAuthFrom({})).toBeNull();
  });
});

describe('fly identity tokens', () => {
  test('accepts the raw JWT, a JSON-quoted one and a token object', () => {
    expect(parseFlyTokenResponse(jwt)).toBe(jwt);
    expect(parseFlyTokenResponse(`${jwt}\n`)).toBe(jwt);
    expect(parseFlyTokenResponse(JSON.stringify(jwt))).toBe(jwt);
    expect(parseFlyTokenResponse(JSON.stringify({ token: jwt }))).toBe(jwt);
  });

  test('rejects anything that is not a JWT', () => {
    expect(() => parseFlyTokenResponse('nope')).toThrow('not a JWT');
    expect(() => parseFlyTokenResponse('{"error":"x"}')).toThrow('not a JWT');
    expect(() => parseFlyTokenResponse('{not json')).toThrow('not a JWT');
  });
});

describe('a federated client', () => {
  const { fetch: ownFetch } = globalThis;
  const { ANTHROPIC_API_KEY: ownKey } = process.env;
  const browser = Object.getOwnPropertyDescriptor(globalThis, 'window');
  /** What each call to Anthropic was sent with, oldest first. */
  let sent: string[];
  let exchanges: number;
  let expiresIn: number;
  let exchangeFails: boolean;
  /** The one access token Anthropic takes. */
  let good: string;

  beforeEach(() => {
    sent = [];
    exchanges = 0;
    expiresIn = 3600;
    exchangeFails = false;
    good = 'token-1';
    process.env.ANTHROPIC_API_KEY = 'a-key-of-this-computer';
    // The board's tests leave a page behind them, and the SDK starts in no browser.
    Reflect.deleteProperty(globalThis, 'window');
    const answer = async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith('http://localhost/v1/tokens/oidc')) return new Response(jwt);
      if (url.endsWith('/v1/oauth/token')) {
        if (exchangeFails) return new Response('down', { status: 400 });
        exchanges += 1;
        return Response.json({
          access_token: `token-${exchanges}`,
          token_type: 'Bearer',
          expires_in: expiresIn
        });
      }
      const headers = new Headers(init?.headers);
      const used = headers.get('authorization') ?? `key ${headers.get('x-api-key')}`;
      sent.push(used);
      return used === `Bearer ${good}`
        ? Response.json({ data: [], has_more: false })
        : Response.json({ error: { type: 'authentication_error' } }, { status: 401 });
    };
    globalThis.fetch = Object.assign(answer, { preconnect: ownFetch.preconnect });
  });

  afterEach(() => {
    globalThis.fetch = ownFetch;
    if (browser) Object.defineProperty(globalThis, 'window', browser);
    if (ownKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = ownKey;
  });

  const client = (onRefreshError?: (error: unknown) => void) => {
    const auth = anthropicAuthFrom(federation);
    if (!auth) throw new Error('the federation identifiers are complete');
    return createAnthropicClient(auth, onRefreshError);
  };

  test('replaces a token about to expire before the call, and never uses a key of the environment', async () => {
    expiresIn = 1;
    const anthropic = client();
    await anthropic.models.list();
    good = 'token-2';
    await anthropic.models.list();
    expect(sent).toEqual(['Bearer token-1', 'Bearer token-2']);
  });

  test('replaces a token Anthropic refuses before its time', async () => {
    const anthropic = client();
    await anthropic.models.list();
    good = 'token-2';
    await anthropic.models.list();
    expect(sent).toEqual(['Bearer token-1', 'Bearer token-1', 'Bearer token-2']);
  });

  test('says when an exchange fails', async () => {
    exchangeFails = true;
    const failures: unknown[] = [];
    const listing = async () => {
      await client((error) => failures.push(error)).models.list();
    };
    await expect(listing()).rejects.toThrow('Token exchange failed');
    expect(failures.length).toBeGreaterThan(0);
  });
});
