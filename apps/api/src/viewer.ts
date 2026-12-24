import { can, type Member, type Role } from '@officina/core';

export interface BoardViewer {
  readonly memberId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly role: Role;
  readonly domains: readonly string[];
}

/** What a view of one task reads of its viewer: who they are and what they may do. */
export type TaskViewer = Pick<BoardViewer, 'memberId' | 'role' | 'domains'>;

export const viewerMember = (viewer: TaskViewer): Member => ({
  id: viewer.memberId,
  role: viewer.role,
  domains: viewer.domains
});

/**
 * Who sees how the work is done: agent runs and their logs (which quote the code), costs and
 * learnings. Maintainers and owners look after the work; contributors and watchers may not have
 * access to the repository at all, so they get the decisions and the trail, not the code or money.
 */
export const seesTechnical = (viewer: TaskViewer): boolean => can(viewer, 'see_runs');
