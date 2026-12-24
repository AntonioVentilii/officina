import {
  can,
  guardsInRequest,
  interviewsRequest,
  ownerHold,
  parseProjectConfig,
  type Blocked,
  type Guard,
  type Member
} from '@officina/core';
import {
  applyCommandIn,
  findRequestedTask,
  inTransaction,
  insertTask,
  loadProjectMember,
  lockProjectConfig,
  nameRequestedTask
} from '@officina/db';
import type { Pool, PoolClient } from 'pg';
import { ERROR_TEXT, TaskCommandError } from './task-errors';
import { actorOf, resolveTarget, type ProjectActor, type Target } from './task-target';

interface OpenedRequest {
  readonly number: number;
  readonly stage: string;
}

interface RequestInput {
  readonly title: string;
  readonly request: string;
  /**
   * Have the interviewer ask first (`true`), or go straight to triage (`false`); left out, as
   * `interviewsByDefault` decides for the requester. The project's config can turn it off for all.
   */
  readonly interview?: boolean | undefined;
  /**
   * The client's name for this request, the same each time it sends it again: a repeat from the
   * same person finds the task the first one opened, rather than opening and interviewing twice.
   */
  readonly requestId?: string | undefined;
}

/**
 * Opens a request: creates the task and records the request text as the first comment. The
 * interviewer then asks follow-up questions before triage, unless it is skipped.
 */
export const createRequest = async (
  pool: Pool,
  input: Target & RequestInput
): Promise<OpenedRequest> =>
  createRequestAs(pool, {
    ...(await resolveTarget(pool, input)),
    title: input.title,
    request: input.request,
    interview: input.interview,
    requestId: input.requestId
  });

export const createRequestAs = async (
  pool: Pool,
  input: ProjectActor & RequestInput
): Promise<OpenedRequest> => {
  const { projectId, memberId } = input;
  const actor = actorOf(input);
  // A request starts paid agent runs, so reading the board is not enough to open one.
  const member = await loadProjectMember(pool, projectId, memberId);
  if (!member || !can(member, 'request'))
    throw new TaskCommandError(
      'watchers can read but not open requests; an owner can give the contributor role',
      403
    );
  // The task, its request and a skipped interview land together, and all of them are decided
  // from one read of the config, taken under the project's lock: a task never exists without its
  // request, and one that skips the interviewer is never seen waiting for it. The same lock makes
  // a repeat of this request wait for the first and then find its task.
  return inTransaction(pool, async (client) => {
    const config = parseProjectConfig(await lockProjectConfig(client, projectId));
    const before = await openedBefore(client, input);
    if (before) return { number: before.number, stage: before.stage };
    const { guards, hold } = guardRequest(config, member, input);
    const { task, number } = await insertTask(client, {
      projectId,
      title: input.title,
      requesterId: memberId,
      via: input.via,
      request: input.request,
      guards,
      ...(hold ? { hold } : {})
    });
    if (input.requestId) await nameRequestedTask(client, task.id, input.requestId);
    if (interviewsRequest(config, member, input.interview) || hold)
      return { number, stage: task.stage };
    const submitted = await applyCommandIn(client, {
      taskId: task.id,
      command: { type: 'submit_request' },
      actor
    });
    if (!submitted.ok) throw new TaskCommandError(ERROR_TEXT[submitted.error]);
    return { number, stage: submitted.task.stage };
  });
};

/** The task an earlier send of this same request opened, when the client named the request. */
const openedBefore = (client: PoolClient, input: ProjectActor & RequestInput) =>
  input.requestId
    ? findRequestedTask(client, {
        projectId: input.projectId,
        requesterId: input.memberId,
        requestId: input.requestId
      })
    : null;

/**
 * By rule, never a model's reading: words about secrets, access, publishing or the project's
 * confidential terms guard the task from the start. A guarded request from someone who may not
 * decide it is born held, in the same transaction, so nothing moves it before the owner answers.
 */
const guardRequest = (
  config: ReturnType<typeof parseProjectConfig>,
  member: Member,
  input: RequestInput
): { guards: Guard[]; hold: Blocked | undefined } => {
  const guards = guardsInRequest(
    `${input.title}\n${input.request}`,
    config.ok ? config.config.guards.confidentialTerms : []
  );
  return { guards, hold: guards.length && !can(member, 'publish') ? ownerHold(guards) : undefined };
};
