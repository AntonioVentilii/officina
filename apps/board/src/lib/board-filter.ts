import { CLOSED, COLUMNS, type Column } from '#lib/stages.ts';
import type { Card, Lane } from '#lib/types.ts';

/** What the board's toolbar narrows the cards to. */
export interface BoardFilter {
  /** Words of a title, or a task's number with or without its `#`. */
  query: string;
  onlyMine: boolean;
  /** The lanes shown; none picked shows every lane. */
  lanes: readonly Lane[];
  /** Adds the column of declined and cancelled tasks. */
  showClosed: boolean;
}

/** A column of the board with the cards the filter leaves in it. */
export type FilledColumn = Omit<Column, 'hue'> & {
  readonly hue: string | undefined;
  readonly cards: readonly Card[];
};

const CLOSED_COLUMN = {
  id: 'closed',
  title: 'Closed',
  hint: 'Declined or cancelled',
  stages: CLOSED,
  hue: undefined
};

const matches = (card: Card, { query, onlyMine, lanes }: BoardFilter): boolean => {
  const q = query.trim().toLowerCase();
  if (q && !card.title.toLowerCase().includes(q) && !`#${card.number}`.includes(q)) return false;
  if (onlyMine && !card.waitingOn.me) return false;
  if (lanes.length && (!card.lane || !lanes.includes(card.lane))) return false;
  return true;
};

/** The board's columns, each with its cards that pass the filter. */
export const boardColumns = (cards: readonly Card[], filter: BoardFilter): FilledColumn[] => {
  const visible = cards.filter((card) => matches(card, filter));
  return [...COLUMNS, ...(filter.showClosed ? [CLOSED_COLUMN] : [])].map((column) => ({
    ...column,
    cards: visible.filter((card) => column.stages.includes(card.stage))
  }));
};
