import { INPUT_LIMITS, checksSchema } from '@officina/core';
import { findTaskIdByNumber } from '@officina/db';
import { handInBuild, type HandInPort } from '@officina/engine';
import { GitHubError } from '@officina/github';
import type { Pool } from 'pg';
import { z } from 'zod';
import { ERROR_TEXT, TaskCommandError } from './task-errors';
import { resolveTarget, type ProjectActor, type Target } from './task-target';

/**
 * What a developer writes to hand a build in, held to the same limits from the board, Claude and
 * the CLI.
 */
export const handInSchema = z.strictObject({
  prTitle: z.string().trim().min(INPUT_LIMITS.prTitle.min).max(INPUT_LIMITS.prTitle.max),
  prBody: z.string().trim().min(1).max(INPUT_LIMITS.prBody).optional(),
  verified: checksSchema.default([]),
  notVerified: checksSchema.default([])
});

/** What a developer hands in with the build they pushed. */
interface HandInInput {
  readonly number: number;
  readonly prTitle: string;
  /** Required in the sections of the project's pull request template when it names one. */
  readonly prBody?: string | undefined;
  readonly verified: readonly string[];
  readonly notVerified: readonly string[];
}

type RefusedHandIn = Extract<Awaited<ReturnType<typeof handInBuild>>, { readonly ok: false }>;

/** Why a hand-in was refused, in words for the developer. */
const refusalText = (refused: RefusedHandIn): string => {
  switch (refused.error) {
    case 'bad_pull_request':
      return refused.problems.join('; ');
    case 'not_installed':
      return 'the GitHub App is not installed on this repository';
    case 'handing_in':
      return 'this build is being handed in; wait for it to finish';
    default:
      return ERROR_TEXT[refused.error];
  }
};

/**
 * A developer hands in the build they claimed and pushed to the task branch, by hand or with their
 * own agents: Officina reads the push from GitHub and sends it to the same review an agent's gets.
 */
export const handInAs = async (
  pool: Pool,
  github: HandInPort | undefined,
  input: ProjectActor & HandInInput & { readonly publicUrl: string }
): Promise<{ stage: string; pullRequest: number | null }> => {
  if (!github) throw new TaskCommandError('the GitHub App is not configured', 503);
  const taskId = await findTaskIdByNumber(pool, input.projectId, input.number);
  if (!taskId) throw new TaskCommandError(`task #${input.number} not found`, 404);
  try {
    const result = await handInBuild(
      { pool, github, publicUrl: input.publicUrl },
      { ...input, taskId }
    );
    if (!result.ok) throw new TaskCommandError(refusalText(result));
    return { stage: result.stage, pullRequest: result.pullRequest };
  } catch (error) {
    if (error instanceof GitHubError)
      throw new TaskCommandError(
        `could not read the task branch on GitHub; push it first (${error.message})`
      );
    throw error;
  }
};

/** A developer's hand-in from the CLI, as the member `--as` names (the project owner by default). */
export const handIn = async (
  pool: Pool,
  github: HandInPort | undefined,
  input: Target & HandInInput & { readonly publicUrl: string }
): Promise<{ stage: string; pullRequest: number | null }> =>
  handInAs(pool, github, { ...input, ...(await resolveTarget(pool, input)) });
