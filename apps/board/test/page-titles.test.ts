/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { browser, mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import { serve } from './served';

const { page } = await import('./app.svelte.ts');
const { default: Board } = await import('../src/routes/+page.svelte');
const { default: Task } = await import('../src/routes/tasks/[number]/+page.svelte');
const { default: Inbox } = await import('../src/routes/inbox/+page.svelte');
const { default: Agents } = await import('../src/routes/agents/+page.svelte');
const { default: Learnings } = await import('../src/routes/learnings/+page.svelte');
const { default: Members } = await import('../src/routes/members/+page.svelte');
const { default: Connect } = await import('../src/routes/connect/+page.svelte');
const { default: SignIn } = await import('../src/routes/signin/+page.svelte');
const { default: NotLoaded } = await import('../src/routes/+error.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

let server: ReturnType<typeof serve>;

beforeEach(() => {
  browser.document.title = 'Officina';
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
  page.params = {};
  page.status = 200;
});

const PAGES = [
  { Page: Board, title: 'Board · Officina' },
  { Page: Inbox, title: 'Inbox · Officina' },
  { Page: Agents, title: 'Agents · Officina' },
  { Page: Learnings, title: 'Learnings · Officina' },
  { Page: Members, title: 'Members · Officina' },
  { Page: Connect, title: 'Connected apps · Officina' },
  { Page: SignIn, title: 'Sign in · Officina' }
];

for (const { Page, title } of PAGES)
  test(`a page's tab reads ${title}`, async () => {
    server = serve(() => ({ grants: [], events: [], github: false }));
    const view = await mountComponent(Page, {});
    expect(browser.document.title).toBe(title);
    await view.close();
  });

test.each([
  { status: 500, title: 'Not loaded', says: 'Officina did not answer', offers: 'Try again' },
  { status: 404, title: 'Not found', says: 'no page at this address', offers: 'Back to the board' }
])(
  'a page that answers $status says why and what to do',
  async ({ status, title, says, offers }) => {
    server = serve(() => ({}));
    page.status = status;
    const view = await mountComponent(NotLoaded, {});
    expect(browser.document.title).toBe(`${title} · Officina`);
    expect(view.page.textContent).toContain(says);
    expect(view.page.querySelector('.btn')?.textContent).toBe(offers);
    await view.close();
  }
);

test("a task's tab reads its number until its title has loaded", async () => {
  page.params = { number: '5' };
  let answer = (_task: unknown) => {};
  server = serve(() => new Promise((resolve) => (answer = resolve)));
  const view = await mountComponent(Task, {});
  expect(browser.document.title).toBe('Task 5 · Officina');
  answer(taskDetail({ number: 5, title: 'Rename settings' }));
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(browser.document.title).toBe('#5 Rename settings · Officina');
  await view.close();
});
