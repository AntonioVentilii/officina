import { BUILD_SENTENCES } from '#lib/build-sentences.ts';
import { CLOSING_SENTENCES } from '#lib/closing.ts';
import type { Sentences } from '#lib/event-sentences.ts';
import { GITHUB_SENTENCES } from '#lib/github-sentences.ts';
import { LINK_SENTENCES } from '#lib/links.ts';
import { MODEL_SENTENCES } from '#lib/model-forced.ts';
import { PLAN_SENTENCES } from '#lib/plan-sentences.ts';
import { QUESTION_SENTENCES } from '#lib/question-handed.ts';
import type { Comment, TaskEvent } from '#lib/types.ts';

/** Every event's sentence, gathered from the module of the feature it belongs to. */
const EVENT_SENTENCES: Sentences = {
  ...PLAN_SENTENCES,
  ...BUILD_SENTENCES,
  ...GITHUB_SENTENCES,
  ...LINK_SENTENCES,
  ...CLOSING_SENTENCES,
  ...MODEL_SENTENCES,
  ...QUESTION_SENTENCES
};

/** An event of a type this board does not know yet still shows, as its type in words. */
const sentence = (event: TaskEvent): string | null => {
  const words = EVENT_SENTENCES[event.type];
  return words ? words(event.payload) : event.type.replaceAll('_', ' ');
};

/**
 * Whether a person typed an event's words. Officina records a review left on GitHub, in the words of
 * whoever wrote it there.
 */
const typedByPerson = ({ actorKind, payload }: Pick<TaskEvent, 'actorKind' | 'payload'>): boolean =>
  actorKind === 'member' || payload.reviewer === 'github';

/** The payload field each event's text below its sentence comes from. */
const DETAIL_FIELDS: Readonly<Record<string, string>> = {
  changes_requested: 'note',
  review_recorded: 'notes',
  build_unchanged: 'note',
  ci_failed: 'details'
};

/** The text a timeline entry shows below its sentence, if any: a question, notes, check output. */
const eventDetail = (event: TaskEvent): string | null => {
  const p = event.payload;
  if (event.type === 'blocked') return String((p.blocked as { question?: string })?.question ?? '');
  const field = DETAIL_FIELDS[event.type];
  const value = field ? p[field] : undefined;
  return value ? String(value) : null;
};

/** The text below an event's sentence, and whether a person typed it. */
interface EventDetail {
  readonly text: string;
  readonly typed: boolean;
}

interface EventItem {
  readonly kind: 'event';
  readonly at: string;
  readonly event: TaskEvent;
  readonly texts: string[];
  readonly details: EventDetail[];
}

/** One entry of the timeline: a comment, or what one actor did at one moment. */
export type TimelineItem =
  EventItem | { readonly kind: 'comment'; readonly at: string; readonly comment: Comment };

const eventItem = (event: TaskEvent): EventItem | null => {
  const text = sentence(event);
  if (!text) return null;
  const extra = eventDetail(event);
  const details = extra ? [{ text: extra, typed: typedByPerson(event) }] : [];
  return { kind: 'event', at: event.at, event, texts: [text], details };
};

/** How close two events of one actor are to count as one moment, in milliseconds. */
const SAME_MOMENT = 2000;

const sameMoment = (a: EventItem, b: EventItem): boolean =>
  a.event.actor === b.event.actor &&
  a.event.via?.id === b.event.via?.id &&
  Math.abs(new Date(b.at).getTime() - new Date(a.at).getTime()) < SAME_MOMENT;

/**
 * A task's events and comments in order. What one actor did at one moment reads as one sentence:
 * "wrote spec version 1, put it in the green lane and moved it to Spec review".
 */
export const timelineItems = (
  events: readonly TaskEvent[],
  comments: readonly Comment[]
): TimelineItem[] => {
  const sorted: TimelineItem[] = [
    ...events.flatMap((event) => eventItem(event) ?? []),
    ...comments.map((comment) => ({ kind: 'comment' as const, at: comment.at, comment }))
  ].sort((a, b) => a.at.localeCompare(b.at));
  const grouped: TimelineItem[] = [];
  for (const item of sorted) {
    const last = grouped.at(-1);
    if (item.kind === 'event' && last?.kind === 'event' && sameMoment(last, item)) {
      last.texts.push(...item.texts);
      last.details.push(...item.details);
    } else {
      grouped.push(item);
    }
  }
  return grouped;
};
