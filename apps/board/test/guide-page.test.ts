/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { signedIn } from './fixtures';
import { serve } from './served';

const { createRawSnippet } = await import('svelte');
const { default: Layout } = await import('../src/routes/+layout.svelte');
const { guide } = await import('../src/lib/state/guide.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');
const { page } = await import('./app.svelte.ts');

let server: ReturnType<typeof serve>;

beforeEach(() => {
  browser.localStorage.clear();
  server = serve(() => new Promise(() => {}));
});

afterEach(() => {
  server.restore();
  guide.open = false;
  page.url = new URL('http://localhost/');
  Object.assign(session, { me: null, projectId: null, status: 'loading' });
});

test('the guide waits until the consent page a sign-in leads to is left', async () => {
  const children = createRawSnippet(() => ({ render: () => '<p></p>' }));
  page.url = new URL('http://localhost/signin?next=%2Fconnect%3Fclient_id%3Dc1');
  const { close } = await mountComponent(Layout, { children });
  // Someone no other test closed the guide for, with no project for the board to load.
  const member = { ...signedIn().member, id: 'new-here' };
  const me = signedIn({ member, projects: [] });
  Object.assign(session, { me, projectId: null, status: 'ready' });
  await drawn();
  expect(guide.open).toBe(false);
  page.url = new URL('http://localhost/connect?client_id=c1');
  await drawn();
  expect(guide.open).toBe(false);
  page.url = new URL('http://localhost/');
  await drawn();
  expect(guide.open).toBe(true);
  await close();
});
