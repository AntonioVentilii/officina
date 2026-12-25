/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import { serve } from './served';
import type { BoardAction } from '../src/lib/types';

const { default: ActionPanel } = await import('../src/lib/components/ActionPanel.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

let server: ReturnType<typeof serve>;

beforeEach(() => {
  server = serve(() => ({ stage: 'triage' }));
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
});

/** The panel of a request whose interview question is open, for someone with these actions. */
const interviewed = (actions: readonly BoardAction[]) =>
  mountComponent(ActionPanel, {
    task: taskDetail({
      stage: 'request',
      blocked: {
        question: 'Which screens?',
        askedOf: 'Bo',
        needs: [],
        options: [],
        version: 3,
        handTo: []
      },
      actions
    }),
    onchanged: async () => true,
    onwatch: () => {}
  });

test('a maintainer the question is not for can send the request on as it is', async () => {
  const view = await interviewed(['submit', 'cancel']);
  await view.click('Submit as is');
  expect(server.requests[0]?.body).toEqual({ type: 'submit' });
  await view.close();
});

test('the requester finds it once, beside their answer', async () => {
  const view = await interviewed(['answer', 'submit', 'cancel']);
  expect(view.page.textContent?.split('Submit as is')).toHaveLength(2);
  await view.close();
});
