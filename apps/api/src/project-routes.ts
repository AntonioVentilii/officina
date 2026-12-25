import { INPUT_LIMITS, LEARNING_DECISIONS, can } from '@officina/core';
import { Elysia } from 'elysia';
import { z } from 'zod';
import type { BoardApiDependencies } from './api-dependencies';
import { HttpError, mutation, parse } from './http';
import { decide as decideLearning } from './learnings';
import { learningsView } from './learnings-view';
import { notificationsView } from './notifications';
import { INVITE_TTL_DAYS, accessLogView, inviteAgain, membersView, rename } from './people';
import { projectViewer, technicalViewer } from './session-viewer';

const renameSchema = z.strictObject({
  name: z.string().trim().min(1).max(INPUT_LIMITS.memberName)
});

const learningDecisionSchema = z.strictObject({
  decision: z.enum(LEARNING_DECISIONS),
  /** When the edit the person read was last rewritten (`null`: never), so an accept is of that edit. */
  rewrittenAt: z.iso.datetime().nullable(),
  note: z.string().trim().max(2_000).optional()
});

/** What a project keeps besides its tasks: learnings, members, the access log and the Inbox. */
export const createProjectRoutes = (deps: BoardApiDependencies) => {
  const { pool } = deps;
  return new Elysia()
    .get('/api/projects/:projectId/learnings', async ({ request, params }) => {
      const viewer = technicalViewer(await projectViewer(pool, request, params.projectId));
      return { learnings: await learningsView(pool, viewer) };
    })
    .post('/api/projects/:projectId/learnings/:learningId', async ({ request, params, body }) => {
      mutation(request);
      const viewer = await projectViewer(pool, request, params.projectId);
      if (!z.uuid().safeParse(params.learningId).success)
        throw new HttpError(404, 'learning not found');
      const input = parse(learningDecisionSchema, body);
      const decided = await decideLearning(
        pool,
        deps.github,
        {
          projectId: viewer.projectId,
          memberId: viewer.memberId,
          role: viewer.role,
          publicUrl: deps.publicUrl
        },
        { id: params.learningId, ...input }
      );
      return { ok: true, rewriting: decided.rewrite === 'requested' };
    })
    .get('/api/projects/:projectId/members', async ({ request, params }) => {
      const viewer = technicalViewer(await projectViewer(pool, request, params.projectId));
      return { members: await membersView(pool, viewer.projectId, viewer.memberId) };
    })
    .post('/api/projects/:projectId/members/:memberId/link', async ({ request, params }) => {
      mutation(request);
      const viewer = await projectViewer(pool, request, params.projectId);
      if (!z.uuid().safeParse(params.memberId).success)
        throw new HttpError(404, 'member not found');
      return {
        ...(await inviteAgain(pool, {
          publicUrl: deps.publicUrl,
          projectId: viewer.projectId,
          viewerRole: viewer.role,
          viewerId: viewer.memberId,
          memberId: params.memberId
        })),
        validDays: INVITE_TTL_DAYS
      };
    })
    .post('/api/projects/:projectId/members/:memberId/name', async ({ request, params, body }) => {
      mutation(request);
      const viewer = await projectViewer(pool, request, params.projectId);
      if (!z.uuid().safeParse(params.memberId).success)
        throw new HttpError(404, 'member not found');
      const { name } = parse(renameSchema, body);
      return {
        name: await rename(pool, {
          projectId: viewer.projectId,
          viewerId: viewer.memberId,
          memberId: params.memberId,
          name
        })
      };
    })
    .get('/api/projects/:projectId/access-log', async ({ request, params }) => {
      const viewer = await projectViewer(pool, request, params.projectId);
      if (!can(viewer, 'see_access_log'))
        throw new HttpError(403, 'only owners see who signed in and what they connected');
      return { events: await accessLogView(pool, viewer.projectId) };
    })
    .get('/api/projects/:projectId/notifications', async ({ request, params }) => {
      const viewer = await projectViewer(pool, request, params.projectId);
      return {
        notifications: await notificationsView(pool, viewer.memberId, viewer.projectId)
      };
    });
};
