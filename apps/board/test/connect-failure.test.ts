/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { signedIn } from './fixtures';
import { serve } from './served';

const { default: SignIn } = await import('../src/routes/signin/+page.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');
const { visited } = await import('./app.svelte.ts');

let member: ReturnType<typeof signedIn> | null;
let server: ReturnType<typeof serve>;

beforeEach(() => {
  server = serve(({ path }) => {
    if (path === '/auth/options') return { github: true };
    if (path === '/auth/redeem') return Response.json({ error: 'already used' }, { status: 410 });
    return member ?? Response.json({ error: 'sign in first' }, { status: 401 });
  });
});

afterEach(() => {
  server.restore();
  browser.history.replaceState(null, '', '/');
  Object.assign(session, { me: null, projectId: null, status: 'loading' });
});

const arriveAt = async (address: string) => {
  browser.history.replaceState(null, '', address);
  const view = await mountComponent(SignIn, {});
  return {
    says: view.page.textContent?.replace(/\s+/g, ' ') ?? '',
    links: [...view.page.querySelectorAll('a')].map((link) => link.getAttribute('href')),
    close: view.close
  };
};

test('a member whose GitHub connection failed is shown the way back to the board', async () => {
  member = signedIn();
  const { says, links, close } = await arriveAt('/signin?error=github_linked_elsewhere');
  expect(says).toContain('connected to another member');
  expect(says).not.toContain('Ask an owner');
  expect(links).toEqual(['/']);
  await close();
});

test('a GitHub sign-in that failed is tried again, with no word of a link', async () => {
  member = null;
  const { says, links, close } = await arriveAt('/signin?error=github_expired');
  expect(says).toContain('expired; try again');
  expect(says).not.toContain('Ask an owner');
  expect(links).toEqual(['/auth/github/start']);
  await close();
});

test('a link already used is still answered with who gives a new one', async () => {
  member = null;
  const { says, close } = await arriveAt('/signin#token');
  expect(says).toContain('already used Ask an owner for a new link.');
  await close();
});

test('a member still signed in who opens their old link again is shown the way to the board', async () => {
  member = signedIn();
  const { says, links, close } = await arriveAt('/signin#token');
  expect(says).toContain('already used');
  expect(says).not.toContain('Ask an owner');
  expect(links).toEqual(['/']);
  await close();
});

test('someone who signed in in another tab goes on to what waits here, once they come back', async () => {
  member = null;
  visited.length = 0;
  const { says, close } = await arriveAt('/signin?next=%2Fconnect%3Fclient_id%3Dc1');
  expect(says).toContain('Sign in with the link an owner sent you.');
  expect(visited).toEqual([]);
  member = signedIn();
  browser.dispatchEvent(new browser.Event('focus'));
  await drawn();
  expect(visited).toEqual(['/connect?client_id=c1']);
  await close();
});

test('a member already signed in is not asked for a link', async () => {
  member = signedIn();
  visited.length = 0;
  const { close } = await arriveAt('/signin?next=%2Fconnect%3Fclient_id%3Dc1');
  await drawn();
  expect(visited).toEqual(['/connect?client_id=c1']);
  await close();
});
