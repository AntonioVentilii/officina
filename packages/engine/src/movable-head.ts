import { GITHUB_REVIEWABLE } from '@officina/core';
import type { StoredTaskContext } from '@officina/db';
import { isInstalled, type InstalledContext } from './repo-ref';

/** A task on a repository Officina is installed on, neither blocked nor paused. */
export const freeOfHold = (context: StoredTaskContext | null): context is InstalledContext =>
  isInstalled(context) && !context.task.blocked && !context.task.paused;

export type MovableContext = InstalledContext & { readonly pullRequest: number };

/**
 * A task whose open pull request holds a head Officina took in, which someone else may still move:
 * a push from outside replaces it, and a review bot's comment sends it back.
 */
export const hasMovableHead = (context: StoredTaskContext | null): context is MovableContext =>
  freeOfHold(context) && context.pullRequest !== null && GITHUB_REVIEWABLE.has(context.task.stage);
