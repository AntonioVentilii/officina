import { INPUT_LIMITS, MODEL_TIERS, checksSchema } from '@officina/core';
import { loadRun } from '@officina/db';
import { Elysia } from 'elysia';
import { z } from 'zod';
import type { BoardApiDependencies } from './api-dependencies';
import { boardView, taskView } from './board';
import { checklistCheckSchema, recordCheckAs } from './checks';
import { commentAs } from './comments';
import { actOnTaskAs, type TaskAction } from './decisions';
import { handInAs } from './hand-in';
import { HttpError, mutation, parse, taskNumber } from './http';
import { roleLabels } from './labels';
import { createRequestAs } from './requests';
import { runLog } from './run-log';
import { agentsView, runsView } from './runs-view';
import { projectViewer, signedIn, technicalViewer, viewerFor } from './session-viewer';

const reason = z.string().trim().min(1).max(INPUT_LIMITS.reason);

const actionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('submit') }),
  z.strictObject({ type: z.literal('accept') }),
  z.strictObject({ type: z.literal('claim') }),
  z.strictObject({ type: z.literal('release') }),
  z.strictObject({ type: z.literal('approve') }),
  // The member withdraws an approval Claude proposed for them; approving confirms it instead.
  z.strictObject({ type: z.literal('discard_proposal') }),
  // A proposed split, sent back to be specced as one task.
  z.strictObject({ type: z.literal('keep_whole') }),
  z.strictObject({
    type: z.literal('changes'),
    note: z.string().trim().min(1).max(INPUT_LIMITS.note)
  }),
  // A free answer is its text; a picked option is its letter, with `text` as an optional note and
  // `version` the task version the question was read at.
  z.strictObject({
    type: z.literal('answer'),
    text: z.string().trim().max(INPUT_LIMITS.answer).default(''),
    option: z.string().trim().min(1).max(INPUT_LIMITS.option).optional(),
    version: z.number().int().positive().optional()
  }),
  z.strictObject({ type: z.literal('decline'), reason }),
  z.strictObject({ type: z.literal('cancel'), reason }),
  // A task whose pull request merged before it was verified is closed as done, with why.
  z.strictObject({ type: z.literal('close_merged'), reason }),
  // A maintainer forces the tier the task's agent steps run on; `null` gives it back to the rule.
  z.strictObject({ type: z.literal('force_model'), tier: z.enum(MODEL_TIERS).nullable() }),
  // An owner hands the waiting question to one member of the project.
  z.strictObject({ type: z.literal('hand_question'), memberId: z.uuid() })
]);

const handInSchema = z.strictObject({
  prTitle: z.string().trim().min(INPUT_LIMITS.prTitle.min).max(INPUT_LIMITS.prTitle.max),
  prBody: z.string().trim().min(1).max(INPUT_LIMITS.prBody).optional(),
  verified: checksSchema.default([]),
  notVerified: checksSchema.default([])
});

const requestSchema = z.strictObject({
  title: z.string().trim().min(INPUT_LIMITS.title.min).max(INPUT_LIMITS.title.max),
  request: z.string().trim().min(1).max(INPUT_LIMITS.request),
  interview: z.boolean().optional(),
  requestId: z.string().trim().min(1).max(INPUT_LIMITS.requestId).optional()
});

const commentSchema = z.strictObject({ body: z.string().trim().min(1).max(INPUT_LIMITS.comment) });

/** A project's board, runs and tasks, and everything a member does to a task. */
export const createTaskRoutes = (deps: BoardApiDependencies) => {
  const { pool } = deps;
  return new Elysia()
    .get('/api/projects/:projectId/board', async ({ request, params }) => {
      const viewer = await projectViewer(pool, request, params.projectId);
      return { tasks: await boardView(pool, viewer), roleLabels: roleLabels() };
    })
    .get('/api/projects/:projectId/runs', async ({ request, params }) => {
      const viewer = technicalViewer(await projectViewer(pool, request, params.projectId));
      const runs = await runsView(pool, viewer, deps.consoleWorkspace);
      return { runs, ...agentsView(runs) };
    })
    .get('/api/projects/:projectId/tasks/:number', async ({ request, params }) => {
      const viewer = await projectViewer(pool, request, params.projectId);
      const task = await taskView(pool, viewer, taskNumber(params.number), deps.consoleWorkspace);
      if (!task) throw new HttpError(404, 'task not found');
      return task;
    })
    .get('/api/runs/:runId/log', async ({ request, params, query }) => {
      const signed = await signedIn(pool, request);
      const run = z.uuid().safeParse(params.runId).success
        ? await loadRun(pool, params.runId)
        : null;
      if (!run || !signed.projects.some((project) => project.id === run.projectId))
        throw new HttpError(404, 'run not found');
      technicalViewer(viewerFor(signed, run.projectId));
      const after = Number(query.after ?? 0);
      return runLog(pool, run.id, Number.isSafeInteger(after) && after > 0 ? after : 0);
    })
    .post('/api/projects/:projectId/tasks', async ({ request, params, body }) => {
      mutation(request);
      const viewer = await projectViewer(pool, request, params.projectId);
      const { interview, ...input } = parse(requestSchema, body);
      return createRequestAs(pool, {
        projectId: viewer.projectId,
        memberId: viewer.memberId,
        ...input,
        skipInterview: interview === undefined ? undefined : !interview
      });
    })
    .post('/api/projects/:projectId/tasks/:number/actions', async ({ request, params, body }) => {
      mutation(request);
      const viewer = await projectViewer(pool, request, params.projectId);
      const action = parse(actionSchema, body) as TaskAction;
      return actOnTaskAs(pool, {
        projectId: viewer.projectId,
        memberId: viewer.memberId,
        number: taskNumber(params.number),
        action
      });
    })
    .post('/api/projects/:projectId/tasks/:number/checks', async ({ request, params, body }) => {
      mutation(request);
      const viewer = await projectViewer(pool, request, params.projectId);
      return recordCheckAs(pool, {
        projectId: viewer.projectId,
        memberId: viewer.memberId,
        number: taskNumber(params.number),
        ...parse(checklistCheckSchema, body)
      });
    })
    .post('/api/projects/:projectId/tasks/:number/hand-in', async ({ request, params, body }) => {
      mutation(request);
      const viewer = await projectViewer(pool, request, params.projectId);
      return handInAs(pool, deps.builds, {
        projectId: viewer.projectId,
        memberId: viewer.memberId,
        number: taskNumber(params.number),
        publicUrl: deps.publicUrl,
        ...parse(handInSchema, body)
      });
    })
    .post('/api/projects/:projectId/tasks/:number/comments', async ({ request, params, body }) => {
      mutation(request);
      const viewer = await projectViewer(pool, request, params.projectId);
      const { body: text } = parse(commentSchema, body);
      await commentAs(pool, {
        projectId: viewer.projectId,
        memberId: viewer.memberId,
        number: taskNumber(params.number),
        text
      });
      return { ok: true };
    });
};
