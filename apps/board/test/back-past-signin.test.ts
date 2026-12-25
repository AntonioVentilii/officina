/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { browser, mountComponent } from './components';
import { serve } from './served';

const { default: SignIn } = await import('../src/routes/signin/+page.svelte');

let server: ReturnType<typeof serve>;

beforeEach(() => {
  server = serve(({ path }) =>
    path === '/auth/options'
      ? { github: false }
      : Response.json({ error: 'already used' }, { status: 410 })
  );
});

afterEach(() => {
  server.restore();
  browser.history.replaceState(null, '', '/');
});

test('the sign-in page takes the link out of the address and leaves the rest of its history entry', async () => {
  const ofSvelteKit = { 'sveltekit:history': 7 };
  browser.history.replaceState(ofSvelteKit, '', '/signin?next=%2Finbox#a-link');
  const view = await mountComponent(SignIn, {});
  expect(browser.location.href).toEndWith('/signin?next=%2Finbox');
  expect(browser.history.state).toEqual(ofSvelteKit);
  await view.close();
});
