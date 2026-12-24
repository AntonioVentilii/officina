import {
  INPUT_LIMITS,
  allowedActions,
  connectionRef,
  interviewOffer,
  parseProjectConfig
} from '@officina/core';
import {
  githubLoginOf,
  listConnectorGrants,
  loadProjectConfig,
  markNotificationRead,
  recordAccessEvent,
  revokeConnectorGrant
} from '@officina/db';
import { Elysia } from 'elysia';
import { z } from 'zod';
import type { BoardApiDependencies } from './api-dependencies';
import { checkAuthorization, consentRedirect, mcpResource } from './connector';
import { HttpError, mutation, parse } from './http';
import { signedIn } from './session-viewer';

const consentSchema = z.strictObject({
  params: z.record(z.string(), z.string().max(4_000)),
  allow: z.boolean()
});

/** What belongs to the signed-in member across projects: who they are, the apps they allowed. */
export const createAccountRoutes = (deps: BoardApiDependencies) => {
  const { pool } = deps;
  return (
    new Elysia()
      .get('/api/me', async ({ request }) => {
        const signed = await signedIn(pool, request);
        const login = await githubLoginOf(pool, signed.member.id);
        return {
          member: {
            id: signed.member.id,
            name: signed.member.displayName,
            email: signed.member.email
          },
          // What the member may do in each project, from the permission matrix, so the board
          // shows only what the API would accept.
          projects: await Promise.all(
            signed.projects.map(async (project) => ({
              ...project,
              can: allowedActions(project),
              // What the new request form offers: the interview's default for this member, which
              // they can still change, or `null` where the project interviews nobody.
              interviews: interviewOffer(
                parseProjectConfig(await loadProjectConfig(pool, project.id)),
                project
              )
            }))
          ),
          github: login ? { login } : null,
          githubAvailable: Boolean(deps.githubLogin),
          // The address members add to Claude, the same one every connector token is issued for.
          connectorUrl: mcpResource(deps.publicUrl),
          // The board's fields hold what people type to the same ceilings the API checks.
          limits: INPUT_LIMITS
        };
      })
      // The connector's consent step: the person, signed in on the board, allows or refuses an
      // app that asked to act as them through `/oauth/authorize`.
      .get('/api/connector/authorization', async ({ request, query }) => {
        const signed = await signedIn(pool, request);
        const checked = await checkAuthorization(pool, deps.publicUrl, query);
        if (!checked.ok) throw new HttpError(400, checked.problem);
        return {
          client: checked.request.client.name,
          returnsTo: new URL(checked.request.redirectUri).host,
          member: signed.member.displayName,
          projects: signed.projects.map((project) => project.name)
        };
      })
      .post('/api/connector/authorization', async ({ request, body }) => {
        mutation(request);
        const signed = await signedIn(pool, request);
        const { params, allow } = parse(consentSchema, body);
        const checked = await checkAuthorization(pool, deps.publicUrl, params);
        if (!checked.ok) throw new HttpError(400, checked.problem);
        const back = await consentRedirect(
          pool,
          deps.publicUrl,
          checked.request,
          allow ? { allow: true, memberId: signed.member.id } : { allow: false }
        );
        await recordAccessEvent(pool, {
          memberId: signed.member.id,
          type: allow ? 'connector_allowed' : 'connector_refused',
          detail: { client: checked.request.client.name }
        });
        return { redirect: back };
      })
      // The apps the member allowed, each one revocable from the board at any time.
      .get('/api/connector/grants', async ({ request }) => {
        const signed = await signedIn(pool, request);
        const grants = await listConnectorGrants(pool, signed.member.id);
        return {
          grants: grants.map((grant) => ({
            id: grant.grantId,
            connection: connectionRef(grant.grantId),
            client: grant.clientName,
            returnsTo: [...new Set(grant.redirectUris.map((uri) => new URL(uri).host))],
            renewedAt: grant.renewedAt
          }))
        };
      })
      .post('/api/connector/grants/:grantId/revoke', async ({ request, params }) => {
        mutation(request);
        const signed = await signedIn(pool, request);
        // A code the board words itself, the same for an id that is not one and one that is gone.
        const grantId = z.uuid().safeParse(params.grantId);
        if (!grantId.success || !(await revokeConnectorGrant(pool, signed.member.id, grantId.data)))
          throw new HttpError(404, 'unknown_grant');
        return { ok: true };
      })
      .post('/api/notifications/:notificationId/read', async ({ request, params }) => {
        mutation(request);
        const signed = await signedIn(pool, request);
        const found =
          z.uuid().safeParse(params.notificationId).success &&
          (await markNotificationRead(pool, signed.member.id, params.notificationId));
        if (!found) throw new HttpError(404, 'notification not found');
        return { ok: true };
      })
  );
};
