import {
  listMemberProjects,
  memberForSession,
  type MemberProject,
  type SessionMember
} from '@officina/db';
import type { Pool } from 'pg';
import { HttpError } from './http';
import { readCookie } from './session-cookie';
import { seesTechnical, type BoardViewer } from './viewer';

/** The member behind a request's session, and what they are in each of their projects. */
export interface Signed {
  readonly member: SessionMember;
  readonly projects: readonly MemberProject[];
}

export const signedIn = async (pool: Pool, request: Request): Promise<Signed> => {
  const token = readCookie(request);
  const member = token ? await memberForSession(pool, token) : null;
  if (!member) throw new HttpError(401, 'sign in first');
  return { member, projects: await listMemberProjects(pool, member.id) };
};

export const projectIdsOf = (signed: Signed) =>
  new Set(signed.projects.map((project) => project.id));

export const viewerFor = (signed: Signed, projectId: string): BoardViewer => {
  const project = signed.projects.find((candidate) => candidate.id === projectId);
  if (!project) throw new HttpError(404, 'project not found');
  return {
    memberId: signed.member.id,
    workspaceId: signed.member.workspaceId,
    projectId,
    role: project.role,
    domains: project.domains
  };
};

/** The signed-in member as a viewer of the project a route names. */
export const projectViewer = async (
  pool: Pool,
  request: Request,
  projectId: string
): Promise<BoardViewer> => viewerFor(await signedIn(pool, request), projectId);

export const technicalViewer = (viewer: BoardViewer): BoardViewer => {
  if (!seesTechnical(viewer)) throw new HttpError(403, 'only maintainers and owners see this');
  return viewer;
};
