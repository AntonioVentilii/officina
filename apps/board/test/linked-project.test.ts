/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { browser, mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import { serve } from './served';

// The board slides its cards into place, which jsdom has nothing to say about.
Object.assign(browser.Element.prototype, { getAnimations: () => [] });

const { page, visited } = await import('./app.svelte.ts');
const { default: TaskPage } = await import('../src/routes/tasks/[number]/+page.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

let server: ReturnType<typeof serve>;

beforeEach(() => {
  server = serve(({ path }) => taskDetail({ number: 5, title: `Task five at ${path}` }));
  const [first] = signedIn().projects;
  session.me = signedIn({ projects: first ? [first, { ...first, id: 'p2' }] : [] });
  session.projectId = 'p1';
  page.params = { number: '5' };
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
  page.params = {};
  page.url = new URL('http://localhost/');
  visited.length = 0;
});

const open = (address: string) => {
  page.url = new URL(address, 'http://localhost');
  return mountComponent(TaskPage, {});
};

test('a link to a project the member is not in opens no task of another project', async () => {
  const view = await open('/tasks/5?project=other');
  expect(view.page.textContent).not.toContain('Task five');
  expect(server.requests).toEqual([]);
  expect(view.page.querySelector('dialog')?.textContent).toContain('a project you are not in');
  await view.click('Back to the board');
  expect(visited).toEqual(['/']);
  await view.close();
});

test('a link to another project of theirs opens its task there', async () => {
  const view = await open('/tasks/5?project=p2');
  expect(session.projectId).toBe('p2');
  expect(view.find('h1', 'Task five').textContent).toBe('Task five at /api/projects/p2/tasks/5');
  await view.close();
});

test('a link that names no project opens the task of the selected one', async () => {
  const view = await open('/tasks/5');
  expect(view.find('h1', 'Task five').textContent).toBe('Task five at /api/projects/p1/tasks/5');
  await view.close();
});
