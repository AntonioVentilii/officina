import { parseProjectConfig, type ProjectConfig } from '@officina/core';
import {
  listProjectMembers,
  loadProjectConfig,
  memberNames,
  openOnboardingTask
} from '@officina/db';
import type { Pool } from 'pg';
import type { BoardViewer } from './viewer';

/** What every view of a project's tasks reads once: its members, their names and its config. */
export interface ProjectFacts {
  readonly members: Awaited<ReturnType<typeof listProjectMembers>>;
  readonly names: ReadonlyMap<string, string>;
  readonly rawConfig: unknown;
  /** The project's config, parsed once; `null` when it is invalid. */
  readonly config: ProjectConfig | null;
  /** The open onboarding task's number: until it is done, no other task is built. */
  readonly onboarding: number | null;
}

export const projectFacts = async (pool: Pool, viewer: BoardViewer): Promise<ProjectFacts> => {
  const [members, names, config, onboarding] = await Promise.all([
    listProjectMembers(pool, viewer.projectId),
    memberNames(pool, viewer.workspaceId),
    loadProjectConfig(pool, viewer.projectId),
    openOnboardingTask(pool, viewer.projectId)
  ]);
  const parsed = parseProjectConfig(config);
  return {
    members,
    names,
    rawConfig: config,
    config: parsed.ok ? parsed.config : null,
    onboarding: onboarding?.number ?? null
  };
};
