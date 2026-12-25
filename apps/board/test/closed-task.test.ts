/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { drawn, mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import { serve } from './served';

const { default: TaskDrawer } = await import('../src/lib/components/TaskDrawer.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');
const { toasts } = await import('../src/lib/state/toasts.svelte.ts');

beforeEach(() => {
  session.me = signedIn();
  session.projectId = 'p1';
  toasts.items = [];
});

afterEach(() => {
  session.me = null;
  session.projectId = null;
  toasts.items = [];
});

test('a task closed while an action is on its way is not loaded again', async () => {
  let accepted = () => {};
  const server = serve(({ body }) =>
    body
      ? new Promise((resolve) => (accepted = () => resolve({ stage: 'speccing' })))
      : taskDetail({ actions: ['accept'] })
  );
  const view = await mountComponent(TaskDrawer, { number: 1 });
  await view.click('Accept');
  const asked = server.requests.length;
  await view.close();
  accepted();
  await drawn();
  expect(toasts.items.map(({ kind }) => kind)).toEqual(['ok']);
  expect(server.requests).toHaveLength(asked);
  server.restore();
});

test('a task closed while it is read again says nothing when that fails', async () => {
  let answer: () => unknown = () => taskDetail({ actions: ['accept'] });
  const server = serve(({ body }) => (body ? { stage: 'speccing' } : answer()));
  const view = await mountComponent(TaskDrawer, { number: 1 });
  let fail = () => {};
  answer = () =>
    new Promise((resolve) => {
      fail = () => resolve(Response.json({ error: 'the database is away' }, { status: 503 }));
    });
  await view.click('Accept');
  await view.close();
  fail();
  await drawn();
  expect(toasts.items.map(({ kind }) => kind)).toEqual(['ok']);
  server.restore();
});
