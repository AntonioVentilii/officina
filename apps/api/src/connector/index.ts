import { withoutTrailingSlash } from '@officina/core';
import { listMemberProjects, loadSessionMember, memberForConnectorToken } from '@officina/db';
import type { HandInPort } from '@officina/engine';
import { Elysia } from 'elysia';
import type { Pool } from 'pg';
import { version } from '../../../../package.json';
import { handleMcp, readMessage, type McpReply } from './mcp';
import {
  authorizationServerMetadata,
  checkAuthorization,
  exchangeToken,
  MCP_PATH,
  mcpResource,
  OAuthError,
  PROTECTED_RESOURCE_METADATA_PATH,
  PROTECTED_RESOURCE_PREFIX,
  protectedResourceMetadata,
  protectedResourceMetadataUrl,
  registerClient,
  SCOPE
} from './oauth';
import type { ToolContext } from './tool';

export { checkAuthorization, consentRedirect, LOOPBACK_HOSTS, mcpResource } from './oauth';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }
  });

const oauthFailure = (error: unknown) => {
  if (error instanceof OAuthError) return json(error.status, error.body());
  throw error;
};

/** The member a token acts for, and the app acting for them. */
type TokenHolder = NonNullable<Awaited<ReturnType<typeof memberForConnectorToken>>>;

/** The access token a request carries, if any. */
const bearerOf = (request: Request): string | undefined =>
  request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];

/**
 * The connector for Claude: OAuth discovery, client registration, the authorization redirect, the
 * token endpoint and the MCP endpoint itself. The consent step needs the board's session, so it
 * lives with the board API (`/api/connector/authorization`).
 */
export const createConnector = (deps: {
  pool: Pool;
  publicUrl: string;
  /** Reads a developer's handed-in push; without it `hand_in_build` says GitHub is not set up. */
  github?: HandInPort | undefined;
}) => {
  const { pool, publicUrl } = deps;
  const resource = mcpResource(publicUrl);
  const board = withoutTrailingSlash(publicUrl);

  const challenge = `Bearer resource_metadata="${protectedResourceMetadataUrl(publicUrl)}", scope="${SCOPE}"`;
  /** No token sent: the challenge tells the client where to start authorizing. */
  const tokenMissing = () =>
    json(401, { error: 'unauthorized' }, { 'www-authenticate': challenge });
  /** A token sent that Officina does not accept for this resource. */
  const tokenInvalid = () =>
    json(
      401,
      { error: 'invalid_token' },
      { 'www-authenticate': `${challenge}, error="invalid_token"` }
    );

  /** What a tool acts with: the member behind the token, their projects and the app's grant. */
  const contextFor = async ({ memberId, via }: TokenHolder): Promise<ToolContext> => {
    const member = await loadSessionMember(pool, memberId);
    if (!member) throw new Error('the member behind a live token is gone');
    return {
      pool,
      publicUrl,
      github: deps.github,
      memberId,
      via,
      workspaceId: member.workspaceId,
      projects: await listMemberProjects(pool, memberId)
    };
  };

  const answerMcp = async (request: Request, holder: TokenHolder): Promise<McpReply> => {
    const read = await readMessage(request);
    return read.ok ? handleMcp(read.message, () => contextFor(holder), version) : read.reply;
  };

  const methodNotAllowed = () => json(405, { error: 'use POST' }, { allow: 'POST' });

  return (
    new Elysia()
      .get(PROTECTED_RESOURCE_PREFIX, () => protectedResourceMetadata(publicUrl))
      .get(PROTECTED_RESOURCE_METADATA_PATH, () => protectedResourceMetadata(publicUrl))
      .get('/.well-known/oauth-authorization-server', () => authorizationServerMetadata(publicUrl))
      .post('/oauth/register', async ({ body }) => {
        try {
          return json(201, await registerClient(pool, body));
        } catch (error) {
          return oauthFailure(error);
        }
      })
      // Checked here so a bad request is shown before anyone signs in, on the board and never at
      // the client's redirect; the consent page checks it again when the person decides.
      .get('/oauth/authorize', async ({ request, query }) => {
        const checked = await checkAuthorization(pool, publicUrl, query);
        if (!checked.ok) return Response.redirect(`${board}/connect?error=${checked.problem}`, 302);
        return Response.redirect(`${board}/connect${new URL(request.url).search}`, 302);
      })
      .post('/oauth/token', async ({ body }) => {
        try {
          return json(200, await exchangeToken(pool, publicUrl, body));
        } catch (error) {
          return oauthFailure(error);
        }
      })
      .get(MCP_PATH, methodNotAllowed)
      .delete(MCP_PATH, methodNotAllowed)
      .post(
        MCP_PATH,
        async ({ request }) => {
          const token = bearerOf(request);
          if (!token) return tokenMissing();
          const holder = await memberForConnectorToken(pool, token, resource);
          if (!holder) return tokenInvalid();
          const reply = await answerMcp(request, holder);
          return reply.status === 202
            ? new Response(null, { status: 202 })
            : json(reply.status, reply.body);
        },
        { parse: 'none' }
      )
  );
};
