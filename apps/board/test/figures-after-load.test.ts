/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { drawn, mountComponent } from './components';
import { boardColumns } from '../src/lib/board-filter';
import { signedIn } from './fixtures';

const { default: BoardToolbar } = await import('../src/lib/components/BoardToolbar.svelte');
const { default: BoardColumn } = await import('../src/lib/components/BoardColumn.svelte');
const { default: Agents } = await import('../src/routes/agents/+page.svelte');
const { default: Learnings } = await import('../src/routes/learnings/+page.svelte');
const { board } = await import('../src/lib/state/board.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');

beforeEach(() => {
  session.me = signedIn();
  session.projectId = 'p1';
  board.loaded = false;
});

afterEach(() => {
  session.me = null;
  session.projectId = null;
  board.loaded = false;
});

test('the board gives no figures until it has loaded', async () => {
  const filter = { query: '', onlyMine: false, lanes: [], showClosed: false };
  const view = await mountComponent(BoardToolbar, { filter, onrequest: () => {} });
  const figures = () => [...view.page.querySelectorAll('.figure')].map((one) => one.textContent);
  expect(figures()).toEqual([]);
  board.loaded = true;
  await drawn();
  expect(figures()).toEqual(['0', '0']);
  await view.close();
});

test('the Agents page says who works and what it cost only once it has loaded', async () => {
  const view = await mountComponent(Agents, {});
  expect(view.page.textContent).not.toMatch(/Nobody|\d/);
  board.loaded = true;
  await drawn();
  expect(view.page.textContent).toContain('Nobody is working right now.');
  expect(view.page.textContent).toContain('$0.00 in total');
  await view.close();
});

test('a column counts its tasks only once the board has loaded', async () => {
  const [column] = boardColumns([], { query: '', onlyMine: false, lanes: [], showClosed: false });
  if (!column) throw new Error('the board has no columns');
  const view = await mountComponent(BoardColumn, {
    column,
    index: 0,
    activeNumber: 0
  });
  const count = () => view.page.querySelector('.column-count')?.textContent;
  expect(count()).toBeUndefined();
  board.loaded = true;
  await drawn();
  expect(count()).toBe('0');
  await view.close();
});

test('the Learnings tabs count only once the board has loaded', async () => {
  const view = await mountComponent(Learnings, {});
  const counts = () => [...view.page.querySelectorAll('.count')].map((one) => one.textContent);
  expect(counts()).toEqual([]);
  board.loaded = true;
  await drawn();
  expect(counts()).toEqual(['0', '0', '0', '0']);
  await view.close();
});
