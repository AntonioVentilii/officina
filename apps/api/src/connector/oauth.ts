import { createHash } from 'node:crypto';
import {
  createConnectorCode,
  loadConnectorClient,
  redeemConnectorCode,
  registerConnectorClient,
  rotateConnectorRefreshToken,
  type ConnectorClient
} from '@officina/db';
import type { Pool } from 'pg';
import { z } from 'zod';

/**
 * Officina is its own OAuth 2.1 authorization server for the connector, as the MCP authorization
 * spec (2025-11-25) and Claude's custom connectors expect: metadata discovery, dynamic client
 * registration, authorization code with PKCE (S256 only), resource indicators, rotating refresh
 * tokens. Signing in is the board's: a person consents on the board while signed in, so the
 * connector acts as an existing member and never creates one.
 */

export const SCOPE = 'officina';
const CODE_TTL_MS = 5 * 60 * 1000;
export const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const origin = (publicUrl: string) => publicUrl.replace(/\/$/, '');

/** Where the connector answers on this site. */
export const MCP_PATH = '/mcp';

/** RFC 9728's well-known prefix, served on its own too for clients that ask without the path. */
export const PROTECTED_RESOURCE_PREFIX = '/.well-known/oauth-protected-resource';

export const PROTECTED_RESOURCE_METADATA_PATH = `${PROTECTED_RESOURCE_PREFIX}${MCP_PATH}`;

/** The connector's address, which is also the `resource` every token is issued for. */
export const mcpResource = (publicUrl: string) => `${origin(publicUrl)}${MCP_PATH}`;

export const protectedResourceMetadataUrl = (publicUrl: string) =>
  `${origin(publicUrl)}${PROTECTED_RESOURCE_METADATA_PATH}`;

/** RFC 9728: where clients find the authorization server for `/mcp`. */
export const protectedResourceMetadata = (publicUrl: string) => ({
  resource: mcpResource(publicUrl),
  resource_name: 'Officina',
  authorization_servers: [origin(publicUrl)],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ['header']
});

/** RFC 8414 authorization server metadata. Clients are public: PKCE replaces a client secret. */
export const authorizationServerMetadata = (publicUrl: string) => ({
  issuer: origin(publicUrl),
  authorization_endpoint: `${origin(publicUrl)}/oauth/authorize`,
  token_endpoint: `${origin(publicUrl)}/oauth/token`,
  registration_endpoint: `${origin(publicUrl)}/oauth/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  // Every answer after the consent page carries `iss`, and RFC 9207 has the server say so here.
  authorization_response_iss_parameter_supported: true,
  scopes_supported: [SCOPE]
});

export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

const isLoopback = (url: URL) => url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);

/** Redirects are https, or http on the loopback interface for apps on the person's computer. */
const allowedRedirect = (raw: string): boolean => {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  return !url.hash && (url.protocol === 'https:' || isLoopback(url));
};

/**
 * Exact match, except that a loopback redirect may use any port (RFC 8252, 7.3): a local app picks
 * a free port each time it listens.
 */
const redirectMatches = (registered: readonly string[], requested: string): boolean =>
  registered.some((candidate) => {
    if (candidate === requested) return true;
    if (!URL.canParse(candidate) || !URL.canParse(requested)) return false;
    const a = new URL(candidate);
    const b = new URL(requested);
    if (!isLoopback(a) || !isLoopback(b)) return false;
    a.port = '';
    b.port = '';
    return a.href === b.href;
  });

export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400
  ) {
    super(description);
  }

  body() {
    return { error: this.error, error_description: this.description };
  }
}

const registrationSchema = z.object({
  redirect_uris: z.array(z.string().max(2_000)).min(1).max(5),
  client_name: z.string().trim().max(200).optional(),
  token_endpoint_auth_method: z.string().optional()
});

/** RFC 7591 dynamic client registration, for public clients only. */
export const registerClient = async (pool: Pool, body: unknown) => {
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success)
    throw new OAuthError('invalid_client_metadata', 'redirect_uris must list 1 to 5 addresses');
  const input = parsed.data;
  if (input.token_endpoint_auth_method && input.token_endpoint_auth_method !== 'none')
    throw new OAuthError(
      'invalid_client_metadata',
      'only public clients (token_endpoint_auth_method none) are supported'
    );
  const bad = input.redirect_uris.find((uri) => !allowedRedirect(uri));
  if (bad)
    throw new OAuthError(
      'invalid_redirect_uri',
      'redirect URIs must be https, or http on localhost, without a fragment'
    );
  const client = await registerConnectorClient(pool, {
    name: input.client_name || 'An MCP client',
    redirectUris: input.redirect_uris
  });
  if (!client)
    throw new OAuthError(
      'temporarily_unavailable',
      'too many registered apps are waiting to be authorized; try again later',
      503
    );
  return {
    client_id: client.id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: client.name,
    redirect_uris: client.redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code']
  };
};

export interface AuthorizationRequest {
  readonly client: ConnectorClient;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly state: string | null;
}

/**
 * Why an authorization request is shown to the person instead of going on to consent. Only the
 * code leaves the API; the board's consent page words each one.
 */
export type AuthorizationProblem =
  | 'unknown_client'
  | 'unregistered_redirect'
  | 'unsupported_response_type'
  | 'pkce_required'
  | 'unknown_resource'
  | 'unknown_scope';

/** Reads the text fields of a query or a form, `null` for one left out or sent as something else. */
const textFields =
  (source: Record<string, unknown>) =>
  (key: string): string | null => {
    const value = source[key];
    return typeof value === 'string' ? value : null;
  };

/** Where the code goes: the address asked for, or the only one the client registered. */
const redirectOf = (client: ConnectorClient, requested: string | null): string | null => {
  const [only, ...others] = client.redirectUris;
  const redirectUri = requested ?? (others.length ? null : (only ?? null));
  return redirectUri && redirectMatches(client.redirectUris, redirectUri) ? redirectUri : null;
};

/** The PKCE challenge a request carries, or `null` when it is missing, malformed or not S256. */
const challengeIn = (value: (key: string) => string | null): string | null => {
  const challenge = value('code_challenge');
  return value('code_challenge_method') === 'S256' &&
    challenge &&
    /^[A-Za-z0-9_-]{43,128}$/.test(challenge)
    ? challenge
    : null;
};

/** Whether a `resource` names the connector, the only thing tokens are issued for, or none at all. */
const namesConnector = (resource: string | null, publicUrl: string): boolean =>
  resource === null || resource.replace(/\/$/, '') === mcpResource(publicUrl);

const scopeAllowed = (scope: string | null): boolean =>
  !scope || scope.split(' ').every((item) => item === SCOPE);

/**
 * Checks an authorization request. Every problem is shown to the person on the board, never sent
 * to the redirect: a client registers itself, so its redirect is only trusted once the person has
 * seen where it leads and decided (RFC 9700, 4.11.2).
 */
export const checkAuthorization = async (
  pool: Pool,
  publicUrl: string,
  query: Record<string, unknown>
): Promise<
  { ok: true; request: AuthorizationRequest } | { ok: false; problem: AuthorizationProblem }
> => {
  const value = textFields(query);
  const fail = (problem: AuthorizationProblem) => ({ ok: false as const, problem });
  const clientId = value('client_id');
  const client = clientId ? await loadConnectorClient(pool, clientId) : null;
  if (!client) return fail('unknown_client');
  const redirectUri = redirectOf(client, value('redirect_uri'));
  if (!redirectUri) return fail('unregistered_redirect');
  if (value('response_type') !== 'code') return fail('unsupported_response_type');
  const codeChallenge = challengeIn(value);
  if (!codeChallenge) return fail('pkce_required');
  if (!namesConnector(value('resource'), publicUrl)) return fail('unknown_resource');
  if (!scopeAllowed(value('scope'))) return fail('unknown_scope');
  return {
    ok: true,
    request: {
      client,
      redirectUri,
      codeChallenge,
      resource: mcpResource(publicUrl),
      state: value('state')
    }
  };
};

/** Where the person's browser goes once they allowed or refused the connector. */
export const consentRedirect = async (
  pool: Pool,
  publicUrl: string,
  request: AuthorizationRequest,
  decision: { allow: true; memberId: string } | { allow: false }
): Promise<string> => {
  const url = new URL(request.redirectUri);
  if (decision.allow) {
    const code = await createConnectorCode(
      pool,
      {
        clientId: request.client.id,
        memberId: decision.memberId,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
        resource: request.resource
      },
      CODE_TTL_MS
    );
    url.searchParams.set('code', code);
  } else {
    url.searchParams.set('error', 'access_denied');
    url.searchParams.set('error_description', 'The person did not allow the connector');
  }
  if (request.state) url.searchParams.set('state', request.state);
  url.searchParams.set('iss', origin(publicUrl));
  return url.href;
};

const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

const tokenResponse = (tokens: { accessToken: string; refreshToken: string }) => ({
  access_token: tokens.accessToken,
  token_type: 'Bearer',
  expires_in: ACCESS_TTL_MS / 1000,
  refresh_token: tokens.refreshToken,
  scope: SCOPE
});

/** What an exchange reads: the form's fields, and the client that sent it, already known. */
interface TokenRequest {
  readonly clientId: string;
  readonly value: (key: string) => string | null;
}

const TOKEN_TTL = { accessTtlMs: ACCESS_TTL_MS, refreshTtlMs: REFRESH_TTL_MS };

const exchangeCode = async (pool: Pool, { clientId, value }: TokenRequest) => {
  const code = value('code');
  const verifier = value('code_verifier');
  if (!code || !verifier) throw new OAuthError('invalid_request', 'code and code_verifier');
  const tokens = await redeemConnectorCode(pool, code, {
    clientId,
    accepts: (grant) =>
      grant.codeChallenge === challengeOf(verifier) &&
      (value('redirect_uri') ?? grant.redirectUri) === grant.redirectUri,
    ...TOKEN_TTL
  });
  if (!tokens) throw new OAuthError('invalid_grant', 'the code is invalid, spent or expired');
  return tokenResponse(tokens);
};

const exchangeRefresh = async (pool: Pool, { clientId, value }: TokenRequest) => {
  const token = value('refresh_token');
  if (!token) throw new OAuthError('invalid_request', 'refresh_token is required');
  const tokens = await rotateConnectorRefreshToken(pool, token, { clientId, ...TOKEN_TTL });
  if (!tokens) throw new OAuthError('invalid_grant', 'the refresh token is invalid or spent');
  return tokenResponse(tokens);
};

/** The token endpoint: an authorization code with its PKCE verifier, or a refresh token. */
export const exchangeToken = async (pool: Pool, publicUrl: string, body: unknown) => {
  const value = textFields(
    (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  );
  const clientId = value('client_id');
  if (!clientId || !(await loadConnectorClient(pool, clientId)))
    throw new OAuthError('invalid_client', 'unknown client_id', 401);
  // An empty `resource` counts as none here.
  if (!namesConnector(value('resource') || null, publicUrl))
    throw new OAuthError('invalid_target', `tokens are only issued for ${mcpResource(publicUrl)}`);

  switch (value('grant_type')) {
    case 'authorization_code':
      return exchangeCode(pool, { clientId, value });
    case 'refresh_token':
      return exchangeRefresh(pool, { clientId, value });
    default:
      throw new OAuthError('unsupported_grant_type', 'authorization_code or refresh_token');
  }
};
