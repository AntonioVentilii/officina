import { can } from '../permissions';
import { REVIEWER_ROLES, reviewerAtWork, type ReviewerRole } from './agent-roles';
import type { Command } from './commands';
import {
  fail,
  memberFor,
  moveTo,
  ok,
  type DecideContext,
  type Decision,
  type Handler
} from './decision';
import type { DomainEvent } from './events';
import { backToBuilding } from './fix-rounds';
import { withWordsOf } from './owner-hold';
import { GITHUB_REVIEWABLE } from './stages';
import type { Task } from './task';

/**
 * Records verdicts on the head under review. An agent reviewer asking for changes ends the round:
 * the next one in order is not started. A GitHub review asking for changes waits for the reviewer
 * at work, so its paid run is not thrown away, and then ends the round too, so one fix round answers
 * every note known. Once every agent reviewer approved and nothing asked for changes, on to the
 * chooser.
 */
const verdictsIn = (
  task: Task,
  context: DecideContext,
  reviews: Task['reviews'],
  events: DomainEvent[]
): Decision => {
  const atWork = reviewerAtWork(reviews);
  const startsNext = atWork !== null && atWork !== reviewerAtWork(task.reviews);
  const agentChanges = REVIEWER_ROLES.some((role) => reviews[role] === 'changes');
  if (agentChanges || (reviews.github === 'changes' && (atWork === null || startsNext))) {
    return backToBuilding(task, context, ...events);
  }
  if (atWork !== null) return ok({ ...task, reviews }, events);
  const [moved, stageEvent] = moveTo(task, 'choosing', { reviews });
  return ok(moved, [...events, stageEvent]);
};

/** Records a review. A maintainer's own review stands in for the agent reviewers and decides at once. */
const reviewed = (
  task: Task,
  context: DecideContext,
  reviewer: ReviewerRole | 'member',
  command: Extract<Command, { type: 'review' }>
): Decision => {
  const recorded: DomainEvent = {
    type: 'review_recorded',
    reviewer,
    verdict: command.verdict,
    notes: command.notes
  };
  if (reviewer !== 'member') {
    return verdictsIn(task, context, { ...task.reviews, [reviewer]: command.verdict }, [recorded]);
  }
  if (command.verdict === 'changes') return backToBuilding(task, context, recorded);
  const [moved, stageEvent] = moveTo(task, 'choosing');
  return ok(moved, [recorded, stageEvent]);
};

export const review: Handler<'review'> = (task, command, actor, context) => {
  if (task.stage !== 'reviewing') return fail('wrong_stage');
  if (actor.kind === 'agent' && (REVIEWER_ROLES as readonly string[]).includes(actor.role))
    return reviewed(task, context, actor.role as ReviewerRole, command);
  const member = memberFor(actor, context);
  if (member === undefined || !can(member, 'steer')) return fail('not_allowed');
  return withWordsOf(reviewed(task, context, 'member', command), context, member, command.notes);
};

export const githubReview: Handler<'github_review'> = (task, command, actor, context) => {
  if (!GITHUB_REVIEWABLE.has(task.stage)) return fail('wrong_stage');
  if (actor.kind !== 'engine') return fail('not_allowed');
  // A review of an earlier head was about code that is no longer there.
  if (command.headSha !== task.headSha) return fail('stale_head');
  const recorded: DomainEvent = {
    type: 'review_recorded',
    reviewer: 'github',
    verdict: 'changes',
    notes: command.notes,
    by: command.by,
    ...('reviewId' in command.source
      ? { githubReviewId: command.source.reviewId }
      : { githubCommentId: command.source.commentId }),
    overviewOnly: command.overviewOnly
  };
  // While the agent reviewers still run, it waits for their verdicts and joins the same fix round.
  return task.stage === 'reviewing'
    ? verdictsIn(task, context, { ...task.reviews, github: 'changes' }, [recorded])
    : backToBuilding(task, context, recorded);
};
