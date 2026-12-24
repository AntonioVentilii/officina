import type { AgentOutput, SpecShape } from '@officina/core';
import type { UnansweredGitHubReview } from '@officina/db';
import type { RunnerRole } from '@officina/runner';
import { MAX_INTERVIEW_QUESTIONS } from './brief';

/**
 * The project's checks on an agent's result, beyond its contract. Each returns the problems, which
 * go back to the agent to fix before the result counts.
 */

export const interviewProblems = (asked: number) => (output: AgentOutput<RunnerRole>) =>
  (output as AgentOutput<'interviewer'>).outcome === 'question' && asked >= MAX_INTERVIEW_QUESTIONS
    ? [`you have asked ${asked} questions already: complete the request now`]
    : [];

const SHAPE_PROBLEMS: Readonly<Record<SpecShape, { wrong: string; problem: string }>> = {
  split: {
    wrong: 'specced',
    problem:
      'a maintainer picked Split when the size check held the build: submit `split`, not one spec'
  },
  whole: {
    wrong: 'split',
    problem:
      'this task is built as one (a sub-task, or a split people kept whole): submit one spec, not `split`'
  }
};

/** A spec whose shape people decided must take it: a proposed split, or one spec. */
export const shapeProblems = (shape: SpecShape | null) => (output: AgentOutput<RunnerRole>) =>
  shape && (output as AgentOutput<'spec'>).outcome === SHAPE_PROBLEMS[shape].wrong
    ? [SHAPE_PROBLEMS[shape].problem]
    : [];

export const planProblems =
  (gate: 'spec_review' | 'verifying', memberIds: ReadonlySet<string>) =>
  (output: AgentOutput<RunnerRole>) => {
    const chosen = output as AgentOutput<'chooser'>;
    const problems = chosen.approval.verifiers
      .filter((verifier) => !memberIds.has(verifier.memberId))
      .map((verifier) => `verifier ${verifier.memberId} is not a member of this project`);
    if (gate === 'verifying' && chosen.checklist.length === 0)
      problems.push('checklist: at verification the checklist must have at least one step');
    return problems;
  };

export const titleProblems = (pattern: string | null) => (output: AgentOutput<RunnerRole>) => {
  const built = output as AgentOutput<'builder' | 'onboarder'>;
  if (!pattern || built.outcome !== 'pushed' || new RegExp(pattern).test(built.prTitle)) return [];
  return [`prTitle "${built.prTitle}" does not match the required pattern ${pattern}`];
};

/**
 * A build round may end `unchanged` only when a GitHub review sent it back and the task still holds
 * the head it would keep, which a pull request closed meanwhile takes away. A round with a GitHub
 * review to answer, one carried from a round the agent reviewers sent back included, must say what
 * it checked and changed (`reviewReply`), even when nothing did: the engine posts that answer on the
 * pull request once the fixes are verified.
 */
export const reviewProblems =
  (reviews: readonly Pick<UnansweredGitHubReview, 'carried'>[], headSha: string | null) =>
  (output: AgentOutput<RunnerRole>): string[] => {
    const built = output as AgentOutput<'builder' | 'onboarder'>;
    const problems: string[] = [];
    if (built.outcome === 'unchanged' && reviews.every((review) => review.carried)) {
      problems.push('`unchanged` only answers a GitHub review, and this round has none');
    } else if (built.outcome === 'unchanged' && headSha === null) {
      problems.push(
        '`unchanged` keeps the head under review, and this task has none: submit `pushed` for the work on the task branch'
      );
    }
    const answers = built.outcome === 'pushed' || built.outcome === 'unchanged';
    if (answers && reviews.length > 0 && !('reviewReply' in built && built.reviewReply)) {
      problems.push('a round with a GitHub review to answer needs `reviewReply`');
    }
    return problems;
  };
