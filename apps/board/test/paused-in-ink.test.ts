/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';

const { default: ActionPanel } = await import('../src/lib/components/ActionPanel.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

beforeEach(() => {
  session.me = signedIn();
});

afterEach(() => {
  session.me = null;
});

/** Whether the panel is the yellow block of whoever has to act. */
const isYellow = async (paused: boolean) => {
  const view = await mountComponent(ActionPanel, {
    task: taskDetail({
      stage: 'building',
      paused,
      waitingOn: { kind: 'people', label: paused ? 'Paused' : 'Your approval', me: true },
      actions: ['cancel']
    }),
    onchanged: async () => true,
    onwatch: () => {}
  });
  const yellow = view.page.querySelector('.action-panel')?.classList.contains('mine');
  await view.close();
  return yellow;
};

test('a paused task is not told as the turn of whoever may resume it', async () => {
  expect(await isYellow(false)).toBe(true);
  expect(await isYellow(true)).toBe(false);
});
