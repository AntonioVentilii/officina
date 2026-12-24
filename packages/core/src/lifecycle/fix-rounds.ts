import type { Blocked } from './blocked';
import { moveTo, ok, type DecideContext, type Decision } from './decision';
import type { DomainEvent } from './events';
import type { Task } from './task';

/**
 * Sends work back to building. Once the lane's fix rounds are used up the task returns to `ready`
 * unassigned and asks a maintainer to decide, instead of looping between agents forever.
 */
export const backToBuilding = (
  task: Task,
  context: DecideContext,
  ...why: DomainEvent[]
): Decision => {
  const lane = task.lane ?? 'standard';
  const limit = context.config.lanes[lane].fixRounds;
  if (task.fixRounds >= limit) {
    const blocked: Blocked = {
      question: `Fix rounds exhausted (${limit}). Answer to let an agent build it again (you can then claim the build), or cancel the task.`,
      askedOf: { role: 'maintainer' }
    };
    const [moved, stageEvent] = moveTo(task, 'ready', {
      assignee: null,
      fixRounds: 0,
      reviews: {},
      blocked
    });
    return ok(moved, [
      ...why,
      {
        type: 'guardrail_tripped',
        guardrail: 'fix_rounds_exhausted',
        details: `limit ${limit}`
      },
      stageEvent,
      { type: 'assigned', assignee: null },
      { type: 'blocked', blocked }
    ]);
  }
  const [moved, stageEvent] = moveTo(task, 'building', {
    fixRounds: task.fixRounds + 1,
    reviews: {}
  });
  return ok(moved, [...why, stageEvent]);
};
