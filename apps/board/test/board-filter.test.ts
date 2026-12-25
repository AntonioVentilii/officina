/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { boardColumns, type BoardFilter } from '../src/lib/board-filter';
import { card } from './fixtures';
import type { Card } from '../src/lib/types';

const NO_FILTER: BoardFilter = { query: '', onlyMine: false, lanes: [], showClosed: false };

/** The numbers of the cards the filter leaves, whatever column they are in. */
const shown = (cards: readonly Card[], filter: Partial<BoardFilter>) =>
  boardColumns(cards, { ...NO_FILTER, ...filter }).flatMap((column) =>
    column.cards.map((item) => item.number)
  );

describe('boardColumns', () => {
  test('every column shows, each with the cards at its stages in the order they came', () => {
    const cards = [card(3, 'building'), card(1, 'triage'), card(2, 'ready'), card(4, 'done')];
    expect(
      boardColumns(cards, NO_FILTER).map((column) => [
        column.id,
        column.cards.map((item) => item.number)
      ])
    ).toEqual([
      ['intake', [1]],
      ['plan', []],
      ['build', [3, 2]],
      ['check', []],
      ['done', [4]]
    ]);
  });

  test('declined and cancelled tasks have a column of their own, only when asked for', () => {
    const cards = [card(1, 'declined'), card(2, 'cancelled'), card(3, 'done')];
    expect(shown(cards, {})).toEqual([3]);
    const closed = boardColumns(cards, { ...NO_FILTER, showClosed: true }).at(-1);
    expect(closed).toMatchObject({ id: 'closed', title: 'Closed', hue: undefined });
    expect(closed?.cards.map((item) => item.number)).toEqual([1, 2]);
  });

  test('words match a title in any case, and a number with or without its hash', () => {
    const cards = [card(12, 'triage', { title: 'Fix the Footer' }), card(7, 'triage')];
    expect(shown(cards, { query: '  footer ' })).toEqual([12]);
    expect(shown(cards, { query: '#7' })).toEqual([7]);
    expect(shown(cards, { query: '12' })).toEqual([12]);
    expect(shown(cards, { query: 'header' })).toEqual([]);
  });

  test('only what waits on the viewer, and only the lanes picked', () => {
    const cards = [
      card(1, 'triage', { waitingOn: { kind: 'people', label: 'Waiting on you', me: true } }),
      card(2, 'triage', { lane: 'red' }),
      card(3, 'triage', { lane: null })
    ];
    expect(shown(cards, { onlyMine: true })).toEqual([1]);
    expect(shown(cards, { lanes: ['red'] })).toEqual([2]);
    expect(shown(cards, { lanes: ['red', 'standard'] })).toEqual([1, 2]);
    expect(shown(cards, { onlyMine: true, lanes: ['red'] })).toEqual([]);
  });
});
