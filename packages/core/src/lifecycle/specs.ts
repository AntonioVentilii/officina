import { computeLane, stricterLane } from '../lanes';
import { fail, memberCan, memberFor, moveTo, ok, type Handler } from './decision';
import type { DomainEvent } from './events';
import { canRequestChanges } from './gates';
import { guardedBy } from './owner-hold';

export const postSpec: Handler<'post_spec'> = (task, command, actor, context) => {
  if (task.stage !== 'speccing') return fail('wrong_stage');
  const allowed =
    (actor.kind === 'agent' && actor.role === 'spec') || memberCan(actor, context, 'request');
  if (!allowed) return fail('not_allowed');
  const predicted = computeLane(command.predictedPaths, context.config.laneMatcher);
  const lane = task.lane ? stricterLane(task.lane, predicted) : predicted;
  const specVersion = task.specVersion + 1;
  const userVisible = task.userVisible || command.userVisible;
  const [guards, guardEvents] = guardedBy(task, context, command.predictedPaths);
  const [moved, stageEvent] = moveTo(task, 'spec_review', {
    lane,
    specVersion,
    userVisible,
    guards,
    splitProposed: command.split === true
  });
  const events: DomainEvent[] = [{ type: 'spec_versioned', version: specVersion }];
  if (lane !== task.lane) events.push({ type: 'lane_changed', from: task.lane, to: lane });
  events.push(...guardEvents);
  if (userVisible !== task.userVisible) events.push({ type: 'user_visible_changed', userVisible });
  events.push(stageEvent);
  return ok(moved, events);
};

export const keepWhole: Handler<'keep_whole'> = (task, _command, actor, context) => {
  if (task.stage !== 'spec_review' || !task.splitProposed) return fail('wrong_stage');
  const member = memberFor(actor, context);
  // Keeping it whole sends the work back, so it is for whoever may ask for changes.
  if (member === undefined || !canRequestChanges(task, context, member)) return fail('not_allowed');
  const [moved, stageEvent] = moveTo(task, 'speccing');
  return ok(moved, [{ type: 'kept_whole' }, stageEvent]);
};
