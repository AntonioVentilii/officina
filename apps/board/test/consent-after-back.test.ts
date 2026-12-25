/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { signedIn } from './fixtures';
import { serve } from './served';

const { default: Connect } = await import('../src/routes/connect/+page.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');
const { page } = await import('./app.svelte.ts');

let server: ReturnType<typeof serve>;

const at = (address: string) => {
  browser.history.replaceState(null, '', address);
  page.url = new URL(address, page.url);
};

beforeEach(() => {
  server = serve(({ method }) =>
    method === 'POST'
      ? { redirect: '#back-to-the-app' }
      : { client: 'Claude', returnsTo: 'claude.ai', member: 'Ada', projects: ['octo/shop'] }
  );
  session.me = signedIn();
  at('/connect?client_id=c1');
});

afterEach(() => {
  server.restore();
  session.me = null;
  at('/');
});

test('someone who comes back from the app can answer it again', async () => {
  const view = await mountComponent(Connect, {});
  const answers = () => ['Allow', 'Refuse'].map((words) => view.find('button', words).disabled);
  await view.click('Refuse');
  expect(answers()).toEqual([true, true]);
  browser.dispatchEvent(new browser.Event('pageshow'));
  await drawn();
  expect(answers()).toEqual([false, false]);
  await view.close();
});
