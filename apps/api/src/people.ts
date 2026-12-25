import { ROLES, can, managesEverywhere, type Role } from '@officina/core';
import {
  createInviteLink,
  createLoginLink,
  findMemberByEmail,
  listAccessEvents,
  listMemberActivity,
  recordAccessEvent,
  resolveProjectId,
  resolveProjectMember,
  setProjectRole,
  upsertMember,
  viewerRolesOver,
  loadProject,
  renameMember,
  type AccessEventRow,
  type AccessEventType,
  type MemberActivity
} from '@officina/db';
import type { Pool } from 'pg';
import { TaskCommandError } from './tasks';

/** How long a sign-in link and an invite link each work; the CLI help states both lifetimes. */
export const SIGN_IN_TTL_MINUTES = 30;
export const INVITE_TTL_DAYS = 7;
const SIGN_IN_TTL_MS = SIGN_IN_TTL_MINUTES * 60 * 1000;
const INVITE_TTL_MS = INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;

/** The token rides in the fragment, which browsers never send to servers or put in referrers. */
export const signInUrl = (publicUrl: string, token: string) =>
  `${publicUrl.replace(/\/$/, '')}/signin#${token}`;

const projectFor = async (pool: Pool, repo: string | undefined) => {
  const projectId = await resolveProjectId(pool, repo);
  if (!projectId)
    throw new TaskCommandError(
      repo ? `no project for ${repo}` : 'several projects exist; pass --repo'
    );
  return { projectId, workspaceId: (await loadProject(pool, projectId))!.workspaceId };
};

/** A one-time sign-in link for an existing member (the project owner by default). */
export const loginLink = async (
  pool: Pool,
  input: { publicUrl: string; email?: string | undefined; repo?: string | undefined }
): Promise<string> => {
  let memberId: string | null;
  if (input.email) {
    memberId = (await findMemberByEmail(pool, input.email))?.id ?? null;
  } else {
    const { projectId } = await projectFor(pool, input.repo);
    memberId = await resolveProjectMember(pool, projectId);
  }
  if (!memberId) throw new TaskCommandError(`${input.email ?? 'the owner'} is not a member`);
  const token = await createLoginLink(pool, memberId, SIGN_IN_TTL_MS);
  // Only the CLI on the server mints these: it is how someone who can reach the server gets in.
  await recordAccessEvent(pool, { memberId, type: 'sign_in_link_created', actor: 'cli' });
  return signInUrl(input.publicUrl, token);
};

/** Adds a person to a project with a role (or changes it) and returns their first sign-in link. */
export const invite = async (
  pool: Pool,
  input: {
    publicUrl: string;
    email: string;
    name: string;
    role: string;
    domains: readonly string[];
    repo?: string | undefined;
  }
): Promise<string> => {
  if (!(ROLES as readonly string[]).includes(input.role))
    throw new TaskCommandError(`--role must be one of ${ROLES.join(', ')}`);
  const { projectId, workspaceId } = await projectFor(pool, input.repo);
  const memberId = await upsertMember(pool, {
    workspaceId,
    email: input.email,
    displayName: input.name
  });
  await setProjectRole(pool, {
    projectId,
    memberId,
    role: input.role as Role,
    domains: input.domains
  });
  const token = await createLoginLink(pool, memberId, INVITE_TTL_MS);
  await recordAccessEvent(pool, {
    memberId,
    projectId,
    type: 'invited',
    detail: { role: input.role, project: (await loadProject(pool, projectId))!.repo },
    actor: 'cli'
  });
  return signInUrl(input.publicUrl, token);
};

export interface MemberView extends MemberActivity {
  /** Whether this viewer may send them a fresh invite link from the board. */
  readonly invitable: boolean;
  /** Whether this viewer may change their name: their own, or one they manage everywhere. */
  readonly renamable: boolean;
}

/**
 * A sign-in link signs in as its member in every project they belong to, so only someone who may
 * manage them in all of those may send another, and only to someone who never signed in: a member
 * who has signed in has their own way back in.
 */
const mayInviteAgain = (rolesOverMember: readonly (Role | null)[], member: MemberActivity) =>
  managesEverywhere(rolesOverMember) && member.firstSignedInAt === null;

/** The project's members as the board's Members page shows them to an owner or maintainer. */
export const membersView = async (
  pool: Pool,
  projectId: string,
  viewerId: string
): Promise<MemberView[]> => {
  const members = await listMemberActivity(pool, projectId);
  const roles = await viewerRolesOver(
    pool,
    viewerId,
    members.map((member) => member.id)
  );
  return members.map((member) => ({
    ...member,
    invitable: mayInviteAgain(roles.get(member.id) ?? [], member),
    renamable: member.id === viewerId || managesEverywhere(roles.get(member.id) ?? [])
  }));
};

/**
 * Changes a member's display name, as the Members page asks: anyone their own, and an owner of
 * every project the member is in someone else's (`renameMember`). Returns the name as stored.
 */
export const rename = async (
  pool: Pool,
  input: { projectId: string; viewerId: string; memberId: string; name: string }
): Promise<string> => {
  const result = await renameMember(pool, input);
  if (result.ok) return result.name;
  if (result.error === 'not_allowed')
    throw new TaskCommandError(
      `${result.name} is also in a project you do not own: they, or an owner of each of their projects, can change their name`,
      403
    );
  if (result.error === 'empty') throw new TaskCommandError('a name cannot be empty', 400);
  throw new TaskCommandError('member not found', 404);
};

/** A fresh invite link for a member who has not signed in yet, valid as long as a first invite. */
export const inviteAgain = async (
  pool: Pool,
  input: {
    publicUrl: string;
    projectId: string;
    viewerRole: Role;
    viewerId: string;
    memberId: string;
  }
): Promise<string> => {
  if (!can({ role: input.viewerRole }, 'manage_members'))
    throw new TaskCommandError('only owners send invite links', 403);
  const result = await createInviteLink(pool, { ...input, ttlMs: INVITE_TTL_MS });
  if (result.ok) {
    await recordAccessEvent(pool, {
      memberId: input.memberId,
      projectId: input.projectId,
      type: 'sign_in_link_created',
      actor: { memberId: input.viewerId }
    });
    return signInUrl(input.publicUrl, result.token);
  }
  if (result.error === 'not_member') throw new TaskCommandError('member not found', 404);
  if (result.error === 'other_projects')
    throw new TaskCommandError(
      `${result.name} is also in a project you do not own: an owner of each of their projects can send the link`,
      403
    );
  throw new TaskCommandError(`${result.name} has already signed in`);
};

const at = (date: Date) => `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const linkUse = (link: MemberActivity['link']): string => {
  if (!link) return '-';
  if (link.usedAt) return at(link.usedAt);
  return link.state === 'expired'
    ? `expired ${at(link.expiresAt)}`
    : `not yet (valid until ${at(link.expiresAt)})`;
};

const table = (rows: readonly (readonly string[])[]): string => {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column]!))
        .join('  ')
        .trimEnd()
    )
    .join('\n');
};

/**
 * The `members` command: who is in the project, when they first signed in, their latest link and
 * whether they used it, their last request to the board (while a session is live) and Claude.
 */
export const membersText = async (pool: Pool, input: { repo?: string | undefined }) => {
  const { projectId } = await projectFor(pool, input.repo);
  const members = await listMemberActivity(pool, projectId);
  return table([
    ['NAME', 'ROLE', 'JOINED', 'LINK SENT', 'LINK USED', 'LAST SEEN', 'CLAUDE'],
    ...members.map((member) => [
      member.name,
      member.role,
      member.firstSignedInAt ? at(member.firstSignedInAt) : 'not yet',
      member.link ? at(member.link.createdAt) : '-',
      linkUse(member.link),
      member.lastSeenAt ? at(member.lastSeenAt) : '-',
      member.claudeConnected ? 'connected' : 'no'
    ])
  ]);
};

/** Whether a text can be the id of an access event, as the log gives it. */
export const isAccessEventId = (text: string): boolean => /^\d{1,18}$/.test(text);

/** How many access events the board and the CLI show at a time: a few weeks of a small team. */
const ACCESS_LOG_PAGE = 200;

const METHODS: Readonly<Record<string, string>> = {
  link: 'with a sign-in link',
  github: 'with GitHub'
};

type Detail = AccessEventRow['detail'];

/** Each kind of access event as words about its member; `by` names who did it for them, if anyone. */
const ACCESS_SENTENCES: Readonly<Record<AccessEventType, (d: Detail, by: string) => string>> = {
  signed_in: (d) =>
    `signed in ${METHODS[d.method ?? ''] ?? ''}${d.login ? ` (@${d.login})` : ''}`.trim(),
  signed_out: () => 'signed out',
  invited: (d, by) => `was invited to ${d.project} as ${d.role}${by}`,
  sign_in_link_created: (_, by) => `was sent a sign-in link${by}`,
  github_linked: (d) => `connected GitHub as @${d.login}`,
  github_unlinked: (d) =>
    d.reason === 'refresh_lost'
      ? `lost GitHub @${d.login}: its renewed token could not be kept, so it must reconnect`
      : d.reason === 'refresh_refused'
        ? `lost GitHub @${d.login}: GitHub no longer accepts its token, so it must reconnect`
        : `disconnected GitHub @${d.login}`,
  connector_allowed: (d) => `allowed ${d.client} to use Officina as them`,
  connector_refused: (d) => `refused ${d.client}`,
  connector_used: (d) => `used Officina from ${d.client}`,
  renamed: (d, by) => `was renamed from ${d.from} to ${d.to}${by}`,
  connector_revoked: (d) =>
    d.reason === 'revoked'
      ? `revoked ${d.client}'s access`
      : `lost ${d.client}'s access: a spent ${d.reason === 'replayed_code' ? 'authorization code' : 'token'} was presented again, so it must reconnect`
};

/** One access event as a sentence about its member, for the board and the CLI alike. */
export const describeAccessEvent = (event: AccessEventRow): string => {
  const by = event.actor
    ? ` by ${event.actor}`
    : event.detail.via === 'cli'
      ? ' from the server CLI'
      : '';
  return ACCESS_SENTENCES[event.type](event.detail, by);
};

/**
 * A page of the project's access log, newest first, as the owners' Members page shows it: the latest
 * events, or the ones older than `before`, and whether older ones are left.
 */
export const accessLogView = async (pool: Pool, projectId: string, before?: string) => {
  const found = await listAccessEvents(pool, projectId, { limit: ACCESS_LOG_PAGE + 1, before });
  const events = found.slice(0, ACCESS_LOG_PAGE).map((event) => ({
    id: event.id,
    at: event.at,
    type: event.type,
    member: event.member,
    text: describeAccessEvent(event)
  }));
  return { events, more: found.length > events.length };
};

/** The `access-log` command: the same log for owners at the server. */
export const accessLogText = async (
  pool: Pool,
  input: { repo?: string | undefined; before?: string | undefined }
) => {
  const { projectId } = await projectFor(pool, input.repo);
  const { events, more } = await accessLogView(pool, projectId, input.before);
  if (events.length === 0)
    return input.before ? 'No older access events.' : 'No access events yet.';
  const lines = table([
    ['WHEN', 'WHO', 'WHAT'],
    ...events.map((event) => [at(event.at), event.member, event.text])
  ]);
  return more ? `${lines}\n\nOlder ones: --before ${events.at(-1)!.id}` : lines;
};
