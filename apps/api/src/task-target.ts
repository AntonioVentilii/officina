import { memberActor, type Actor, type ConnectedApp } from '@officina/core';
import { findTaskIdByNumber, resolveProjectId, resolveProjectMember } from '@officina/db';
import type { Pool } from 'pg';
import { TaskCommandError } from './task-errors';

export interface Target {
  readonly repo?: string | undefined;
  readonly asEmail?: string | undefined;
}

/** The project of a repository, or the only one there is when none is named. */
export const projectNamed = async (pool: Pool, repo: string | undefined): Promise<string> => {
  const projectId = await resolveProjectId(pool, repo);
  if (!projectId)
    throw new TaskCommandError(
      repo
        ? `no project for ${repo}`
        : 'no single project to use: pass --repo when there are several, or register the first with add-project'
    );
  return projectId;
};

export const taskNotFound = (number: number) =>
  new TaskCommandError(`task #${number} not found`, 404);

/** The task a person names by its number. */
export const taskIdOf = async (pool: Pool, projectId: string, number: number): Promise<string> => {
  const taskId = await findTaskIdByNumber(pool, projectId, number);
  if (!taskId) throw taskNotFound(number);
  return taskId;
};

/** The project a CLI command names, and the member it acts as (the project owner by default). */
export const resolveTarget = async (pool: Pool, target: Target) => {
  const projectId = await projectNamed(pool, target.repo);
  const memberId = await resolveProjectMember(pool, projectId, target.asEmail);
  if (!memberId) {
    throw new TaskCommandError(
      target.asEmail
        ? `${target.asEmail} is not a member of this project`
        : 'the project has no owner'
    );
  }
  const actor: Actor = { kind: 'member', memberId };
  return { projectId, memberId, actor };
};

/** A person acting on one project, already identified (by a session, or by the CLI's --as). */
export interface ProjectActor {
  readonly projectId: string;
  readonly memberId: string;
  /** The connected app acting for the member, recorded on what it does; absent on the board. */
  readonly via?: ConnectedApp | undefined;
}

export const actorOf = (input: ProjectActor): Actor => memberActor(input.memberId, input.via);
