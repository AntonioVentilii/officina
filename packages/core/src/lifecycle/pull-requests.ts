import type { Blocked } from './blocked';
import { fail, moveTo, ok, type Handler } from './decision';
import type { DomainEvent } from './events';
import { backToBuilding } from './fix-rounds';
import { heldForOwner } from './owner-hold';
import { GITHUB_REVIEWABLE, WITH_PULL_REQUEST } from './stages';

export const ciFailed: Handler<'ci_failed'> = (task, command, actor, context) => {
  // Before merging too: nobody should review, plan or verify a head whose checks are red.
  if (!GITHUB_REVIEWABLE.has(task.stage)) return fail('wrong_stage');
  if (actor.kind !== 'engine') return fail('not_allowed');
  if (command.headSha !== task.headSha) return fail('stale_head');
  return backToBuilding(task, context, {
    type: 'ci_failed',
    headSha: command.headSha,
    details: command.details
  });
};

export const pullRequestClosed: Handler<'pull_request_closed'> = (task, command, actor) => {
  if (actor.kind !== 'engine') return fail('not_allowed');
  if (task.headSha === null || !WITH_PULL_REQUEST.has(task.stage)) return fail('wrong_stage');
  // The work on GitHub is gone, so the task cannot wait for it: it goes back to the start of
  // the build, held for a person, who rebuilds it (a new pull request opens on the next push)
  // or cancels it. An onboarding task left here would otherwise hold the project forever.
  // A hold for the owner stays: only the owner lifts it, and their answer restarts the build.
  const ownersHold = heldForOwner(task.blocked) ? task.blocked : null;
  const blocked: Blocked = ownersHold ?? {
    question: `Pull request #${command.pullRequest} was closed without being merged. Answer to build the change again on a new pull request, or cancel the task.`,
    askedOf: { role: 'maintainer' }
  };
  const [moved, stageEvent] = moveTo(task, 'ready', {
    assignee: null,
    headSha: null,
    fixRounds: 0,
    reviews: {},
    blocked
  });
  const events: DomainEvent[] = [
    { type: 'pull_request_closed', pullRequest: command.pullRequest },
    stageEvent,
    { type: 'assigned', assignee: null }
  ];
  return ok(moved, ownersHold ? events : [...events, { type: 'blocked', blocked }]);
};
