import {
  can,
  guardsInRequest,
  heldForOwner,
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
  loadBoardTask,
  loadProjectMember,
  loadTaskContext,
  lockProjectConfig,
  nameRequestedTask
} from '@officina/db';
import type { Pool, PoolClient } from 'pg';
import { ERROR_TEXT, TaskCommandError } from './task-errors';
import { actorOf, resolveTarget, type ProjectActor, type Target } from './task-target';

interface RequestInput {
  readonly title: string;
  readonly request: string;
  /**
   * Skip the interviewer and go straight to triage (`true`), or have it (`false`); left out, as
   * `interviewsByDefault` decides for the requester. The project's config can turn it off for all.
   */
  readonly skipInterview?: boolean | undefined;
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
): Promise<{ number: number; stage: string }> =>
  createRequestAs(pool, {
    ...(await resolveTarget(pool, input)),
    title: input.title,
    request: input.request,
    skipInterview: input.skipInterview,
    requestId: input.requestId
  });

export const createRequestAs = async (
  pool: Pool,
  input: ProjectActor & RequestInput
): Promise<{ number: number; stage: string }> => {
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
  const opened = await inTransaction(pool, async (client) => {
    const config = parseProjectConfig(await lockProjectConfig(client, projectId));
    const before = await openedBefore(client, input);
    if (before) return before;
    const { guards, hold } = guardRequest(config, member, input);
    const { task } = await insertTask(client, {
      projectId,
      title: input.title,
      requesterId: memberId,
      via: input.via,
      request: input.request,
      guards,
      ...(hold ? { hold } : {})
    });
    if (input.requestId) await nameRequestedTask(client, task.id, input.requestId);
    const interview = interviewsRequest(
      config,
      member,
      input.skipInterview === undefined ? undefined : !input.skipInterview
    );
    if (interview || hold) return task;
    const submitted = await applyCommandIn(client, {
      taskId: task.id,
      command: { type: 'submit_request' },
      actor
    });
    if (!submitted.ok) throw new TaskCommandError(ERROR_TEXT[submitted.error]);
    return submitted.task;
  });
  const { number } = (await loadTaskContext(pool, opened.id))!;
  return { number, stage: opened.stage };
};

/** What a person is told of a request held for an owner; how to follow it is each surface's own. */
export const HELD_FOR_OWNER =
  'It touches something only an owner may allow, so it waits for an owner to decide before any agent reads it';

/**
 * Whether a request just opened is held for an owner: it stays at `request`, like one the
 * interviewer reads, but no agent does until the owner answers.
 */
export const heldAtOpening = async (
  pool: Pool,
  projectId: string,
  number: number
): Promise<boolean> => {
  const row = await loadBoardTask(pool, projectId, number);
  return row !== null && heldForOwner(row.blocked);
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
