import type { StoredTaskContext } from '@officina/db';
import type { RepoRef } from '@officina/github';

/** A task of a project Officina's GitHub App is installed on. */
export type InstalledContext = StoredTaskContext & { readonly installationId: number };

export const isInstalled = (context: StoredTaskContext | null): context is InstalledContext =>
  context !== null && context.installationId !== null;

/** The repository a GitHub call about the task names. */
export const installedRef = ({ installationId, repo }: InstalledContext): RepoRef => ({
  installationId,
  repo
});

/** `installedRef`, or `null` when the App is not installed on the task's project. */
export const repoRefIn = (context: StoredTaskContext): RepoRef | null =>
  isInstalled(context) ? installedRef(context) : null;
