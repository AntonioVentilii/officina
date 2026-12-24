import { errorText } from '@officina/core';
import { listActiveTaskIds } from '@officina/db';
import {
  adoptOutsidePushes,
  cancelStaleAutoMerges,
  collectDueSteps,
  finishVerifiedSpecs,
  forwardHeldReviews,
  forwardSettledComments,
  openMissingPullRequests,
  requestCopilotReviews,
  syncChecklistComments,
  type OnBehalf
} from '@officina/engine';
import type { GitHubClient } from '@officina/github';
import type { Pool } from 'pg';
import { catchUpLearningPullRequests, catchUpLeftAccepts, catchUpPullRequests } from './catch-up';
import type { Log } from './log';

/** What a scheduler pass over one project works with. */
interface ProjectPass {
  readonly pool: Pool;
  readonly github: GitHubClient;
  readonly publicUrl: string;
  readonly onBehalf?: OnBehalf | undefined;
  readonly projectId: string;
  /** The tasks active when the pass started. */
  readonly active: readonly string[];
}

/** What a step could not do, for the log: usually one task or pull request, with why. */
interface Failure {
  readonly error: string;
}

interface PassStep {
  /** What the log says of each failure. */
  readonly failed: string;
  readonly run: (pass: ProjectPass) => Promise<readonly Failure[]>;
}

/** The failures a step returns or, when it throws as a whole, that one: the steps after it still run. */
const caught = (work: Promise<readonly Failure[]>): Promise<readonly Failure[]> =>
  work.catch((error: unknown) => [{ error: errorText(error) }]);

/**
 * A step over the tasks active now, since it acts on what the steps before it moved. Reading them is
 * part of the step: when that fails, the due steps already collected still run.
 */
const withActive = (
  { pool, projectId }: ProjectPass,
  work: (active: readonly string[]) => Promise<readonly Failure[]>
) => caught(listActiveTaskIds(pool, projectId).then(work));

/**
 * Before the due steps are collected, so they follow the head taken in, and before the merge work,
 * which writes Officina's own status commit on the branch.
 */
const BEFORE_DUE_STEPS: readonly PassStep[] = [
  {
    failed: 'outside push check failed',
    run: ({ pool, github, active }) => adoptOutsidePushes(pool, github, active)
  },
  // After the outside pushes, so a review of a head taken in is dropped (one not taken in yet
  // makes the reviews wait), and before the due steps and the merge work, so nothing starts or
  // merges on a head the review sends back.
  {
    failed: 'held review forwarding failed',
    run: ({ pool, github, active }) => forwardHeldReviews(pool, github, active)
  },
  {
    failed: 'bot comment forwarding failed',
    run: ({ pool, github, active }) => forwardSettledComments(pool, github, active)
  }
];

const AFTER_DUE_STEPS: readonly PassStep[] = [
  {
    failed: 'spec status update failed',
    run: ({ pool, github, active, onBehalf }) =>
      caught(finishVerifiedSpecs(pool, github, active, onBehalf))
  },
  // After the verifications above, so a result verified in this pass already says so.
  {
    failed: 'checklist comment update failed',
    run: ({ pool, github, active, publicUrl }) =>
      syncChecklistComments(pool, github, active, publicUrl)
  },
  // After the step that may merge a pull request straight away, so that merge reaches its task in
  // the same pass.
  {
    failed: 'pull request state catch-up failed',
    run: (pass) => withActive(pass, (active) => catchUpPullRequests(pass.pool, pass.github, active))
  },
  {
    failed: 'learning pull request catch-up failed',
    run: ({ pool, github, projectId }) =>
      caught(catchUpLearningPullRequests(pool, github, projectId))
  },
  {
    failed: 'learning accept catch-up failed',
    run: ({ pool, github, projectId }) => caught(catchUpLeftAccepts(pool, github, projectId))
  },
  {
    failed: 'pull request catch-up failed',
    run: (pass) =>
      withActive(pass, (active) =>
        openMissingPullRequests(pass.pool, pass.github, active, pass.publicUrl)
      )
  },
  {
    failed: 'copilot review request failed',
    run: (pass) =>
      withActive(pass, (active) => requestCopilotReviews(pass.pool, active, pass.onBehalf))
  },
  {
    failed: 'auto-merge cancel failed',
    run: ({ pool, github, projectId }) => caught(cancelStaleAutoMerges(pool, github, projectId))
  }
];

/** Runs the steps one after the other, in the order given, and logs what each could not do. */
const runSteps = async (steps: readonly PassStep[], pass: ProjectPass, log: Log) => {
  for (const { failed, run } of steps)
    for (const failure of await run(pass)) log(failed, { projectId: pass.projectId, ...failure });
};

/**
 * One project's share of a scheduler pass: what GitHub holds that Officina missed, the steps due
 * now, then the work around merges. Returns the due steps; it may throw, and `collectEachProject`
 * keeps the other projects going.
 */
export const passProject = async (
  { log, ...input }: Omit<ProjectPass, 'projectId' | 'active'> & { readonly log: Log },
  projectId: string
) => {
  const pass = { ...input, projectId, active: await listActiveTaskIds(input.pool, projectId) };
  await runSteps(BEFORE_DUE_STEPS, pass, log);
  const { due, failures } = await collectDueSteps(input, projectId);
  for (const failure of failures) log('due step check failed', { projectId, ...failure });
  await runSteps(AFTER_DUE_STEPS, pass, log);
  return due;
};
