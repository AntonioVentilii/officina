import { can, type Member, type Role } from '@officina/core';
import type { MemberProject } from '@officina/db';

export interface BoardViewer {
  readonly memberId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly role: Role;
  readonly domains: readonly string[];
}

/** A member as a viewer of one of their projects, by what they are in it. */
export const viewerOf = (
  { memberId, workspaceId }: Pick<BoardViewer, 'memberId' | 'workspaceId'>,
  project: MemberProject
): BoardViewer => ({
  memberId,
  workspaceId,
  projectId: project.id,
  role: project.role,
  domains: project.domains
});

export const viewerMember = (viewer: BoardViewer): Member => ({
  id: viewer.memberId,
  role: viewer.role,
  domains: viewer.domains
});

/**
 * Who sees how the work is done: agent runs and their logs (which quote the code), costs and
 * learnings. Maintainers and owners look after the work; contributors and watchers may not have
 * access to the repository at all, so they get the decisions and the trail, not the code or money.
 */
export const seesTechnical = (viewer: BoardViewer): boolean => can(viewer, 'see_runs');
