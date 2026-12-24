import {
  failIdleLearningRewrite,
  failLearningRewrite,
  insertLearnings,
  learnerHasLooked,
  learningAwaitingRewrite,
  rewriteLearningEdit,
  startLearningRewriteRun,
  type LearningRow,
  type NewRun
} from '@officina/db';
import { PROJECT_SKIP_REASONS, claimStep, type SkipReason } from './claim';
import { learnerBrief, rewriteBrief } from './learner-brief';
import { learnerRun } from './learner-run';
import { learningProblems, rewriteProblems } from './learning-problems';
import type { EngineDependencies, StepResult } from './step';

/**
 * A rewrite gets one more run when the engine loses the first (a restart fails it); after that it
 * fails, so a lost run never turns into a session on every pass.
 */
const REWRITE_ATTEMPTS = 2;

const blockedByProject = (reason: SkipReason) =>
  (PROJECT_SKIP_REASONS as readonly SkipReason[]).includes(reason);

/**
 * Looks back at one done task and proposes what the project or the agents should learn from it,
 * or rewrites the edit of one of its learnings that no longer applies. The task itself never
 * changes; the learnings wait for people to accept or reject them.
 */
export const runLearnerStep = async (
  deps: EngineDependencies,
  taskId: string
): Promise<StepResult> => {
  const { pool } = deps;
  // What the run is for is settled once, before it is claimed: a learning settled meanwhile is found
  // so by the claim, and never turns the run into a second look back.
  const rewrite: LearningRow | null = await learningAwaitingRewrite(pool, taskId);
  const claimed = await claimStep(pool, {
    taskId,
    role: 'learner',
    // One look back per task: a finished or failed attempt is never repeated. A rewrite people
    // asked for is due whenever it waits.
    isDue: async (context) =>
      rewrite !== null ||
      (context.task.stage === 'done' && !(await learnerHasLooked(pool, taskId))),
    ...(rewrite && {
      start: (run: NewRun) => startLearningRewriteRun(pool, run, rewrite.id, REWRITE_ATTEMPTS)
    })
  });
  if (!claimed.ok) {
    // A rewrite the project cannot run would otherwise wait on every pass, and block its accept.
    if (rewrite && blockedByProject(claimed.reason))
      await failIdleLearningRewrite(pool, rewrite.id);
    return { status: 'skipped', reason: claimed.reason };
  }
  const step = claimed.step;
  const { context, config, runId, repoRef } = step;
  const checkEdits = learningProblems({ deps, repoRef, branch: context.defaultBranch, config });

  if (rewrite) {
    return learnerRun(deps, step, {
      brief: () => rewriteBrief(context, config, rewrite),
      validate: rewriteProblems(rewrite, checkEdits),
      keep: async ({ learnings: [rewritten] }) =>
        rewritten
          ? rewriteLearningEdit(pool, rewrite.id, rewritten.edit)
          : failLearningRewrite(pool, rewrite.id),
      lose: () => failLearningRewrite(pool, rewrite.id)
    });
  }
  return learnerRun(deps, step, {
    brief: async () => (await learnerBrief(deps, taskId, config)) ?? '',
    validate: checkEdits,
    keep: (output) =>
      insertLearnings(pool, {
        projectId: context.projectId,
        taskId,
        runId,
        learnings: output.learnings
      }),
    lose: async () => {}
  });
};
