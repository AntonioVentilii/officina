/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';

// The board slides its cards into place, which jsdom has nothing to say about.
Object.assign(browser.Element.prototype, { getAnimations: () => [] });

const { default: BoardView } = await import('../src/lib/components/BoardView.svelte');
const { board } = await import('../src/lib/state/board.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');

const TASKS = [
  taskDetail({ number: 1, title: 'Change the price', lane: 'red' }),
  taskDetail({ number: 2, title: 'Fix a typo', lane: 'standard' })
];

beforeEach(() => {
  const [maintained] = signedIn().projects;
  session.me = signedIn({
    projects: maintained ? [maintained, { ...maintained, id: 'p2', can: ['see'] }] : []
  });
  session.projectId = 'p1';
  board.loaded = true;
  board.tasks = TASKS;
});

afterEach(() => {
  session.me = null;
  session.projectId = null;
  board.loaded = false;
  board.tasks = [];
});

test('a lane picked in one project hides nothing in one without the lane buttons', async () => {
  const view = await mountComponent(BoardView, {});
  const cards = () => view.page.querySelectorAll('.task-card').length;
  await view.click('Sensitive');
  expect(cards()).toBe(1);
  session.projectId = 'p2';
  await drawn();
  expect(view.page.querySelector('[aria-label="Risk"]')).toBeNull();
  expect(cards()).toBe(2);
  // Back where the buttons show it, the choice is still theirs.
  session.projectId = 'p1';
  await drawn();
  expect(view.find('button', 'Sensitive').getAttribute('aria-pressed')).toBe('true');
  expect(cards()).toBe(1);
  await view.close();
});
