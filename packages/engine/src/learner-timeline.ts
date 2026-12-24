import { FORMER_MEMBER, clip, dollars, type DomainEvent } from '@officina/core';
import { domainEventOf, type RunRow, type TaskEventRow } from '@officina/db';

const minutes = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 60_000);

const duration = (total: number) =>
  total < 60
    ? `${total} min`
    : total < 1440
      ? `${(total / 60).toFixed(1)} h`
      : `${(total / 1440).toFixed(1)} days`;

/** The time from one moment to another, in words. */
export const timeBetween = (from: Date, to: Date): string => duration(minutes(from, to));

/** How each event reads in the timeline; `null` leaves it out, and one not listed reads as its name. */
const EVENT_TEXT: {
  readonly [K in DomainEvent['type']]?: (event: Extract<DomainEvent, { type: K }>) => string | null;
} = {
  stage_changed: (event) => `stage ${event.from} -> ${event.to}`,
  lane_changed: (event) => `lane ${event.from ?? 'none'} -> ${event.to}`,
  spec_versioned: (event) => `spec version ${event.version}`,
  approval_planned: ({ gate, plan, added }) => {
    const extra = added.map((item) => JSON.stringify(item)).join(', ');
    return `approval plan for ${gate}: depth ${plan.depth}${extra ? `, added ${extra}` : ''}. ${plan.rationale}`;
  },
  approval_recorded: (event) =>
    `approved ${event.gate}${event.satisfied ? ' (gate passed)' : ' (more approvals needed)'}`,
  changes_requested: (event) => `changes requested at ${event.stage}: ${clip(event.note, 1500)}`,
  pushed: (event) =>
    `${event.outside ? 'pushed from outside Officina' : 'pushed'} ${event.changedPaths.length} files, ${event.diffLines} lines`,
  build_unchanged: (event) => `kept the head, nothing to change: ${clip(event.note, 1500)}`,
  review_recorded: (event) =>
    `review ${event.verdict} by ${event.reviewer}: ${clip(event.notes, 1500)}`,
  guardrail_tripped: (event) => `guardrail ${event.guardrail}: ${event.details}`,
  ci_failed: (event) => `CI failed: ${clip(event.details, 800)}`,
  blocked: (event) => `question: ${clip(event.blocked.question, 1000)}`,
  unblocked: (event) => `answered: ${clip(event.answer, 1000)}`,
  closed: (event) => `closed as ${event.stage}: ${event.reason}`,
  assigned: () => null,
  user_visible_changed: () => null
};

const describeEvent = (row: TaskEventRow): string | null => {
  const event = domainEventOf(row);
  const text = EVENT_TEXT[event.type] as ((event: DomainEvent) => string | null) | undefined;
  return text ? text(event) : row.type.replaceAll('_', ' ');
};

/** Names an actor to the learner, with the project's members by id. */
export const actorNames =
  (members: readonly { readonly id: string; readonly name: string }[]) =>
  (actor: TaskEventRow['actor']): string => {
    if (actor.kind === 'agent') return `${actor.role} agent`;
    if (actor.kind !== 'member') return 'engine';
    return members.find((member) => member.id === actor.memberId)?.name ?? FORMER_MEMBER;
  };

/** One line per event that says something: when, who and what. */
export const timelineLines = (
  events: readonly TaskEventRow[],
  who: ReturnType<typeof actorNames>
): string[] =>
  events.flatMap((event) => {
    const text = describeEvent(event);
    return text
      ? [`- ${event.createdAt.toISOString().slice(0, 16)} ${who(event.actor)}: ${text}`]
      : [];
  });

export const runLine = (run: RunRow) =>
  `- ${run.role} at ${run.stage}: ${run.status}` +
  (run.startedAt && run.finishedAt ? `, ${timeBetween(run.startedAt, run.finishedAt)}` : '') +
  (run.costCents !== null ? `, ${dollars(run.costCents)}` : '');
