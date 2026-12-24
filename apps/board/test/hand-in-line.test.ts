/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import { serve } from './served';

const { default: ActionPanel } = await import('../src/lib/components/ActionPanel.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

const built = taskDetail({
  stage: 'building',
  waitingOn: { kind: 'people', label: 'Bo builds it', me: false },
  actions: ['cancel']
});
const handingIn = taskDetail({
  ...built,
  handingIn: { by: 'Bo', you: false, since: '2026-01-01T00:00:00Z' },
  actions: ['comment']
});
const question = {
  question: 'Which name?',
  askedOf: 'you',
  needs: [],
  options: [],
  version: 3,
  handTo: []
};

const panel = async (task: typeof built) => {
  const view = await mountComponent(ActionPanel, {
    task,
    onchanged: async () => true,
    onwatch: () => {}
  });
  const lines = () =>
    [...view.page.querySelectorAll('.working .label')].map((line) => line.textContent);
  return { ...view, lines };
};

for (const [section, extra] of [
  ['a person', {}],
  ['an agent', { waitingOn: { kind: 'agent', label: 'The builder', me: false } }],
  ['an answer', { blocked: question }]
] as const)
  test(`a hand-in under way shows with the cancel form open, on a task that waits for ${section}`, async () => {
    const view = await panel({ ...built, ...extra });
    await view.click('Cancel this task');
    await view.write(view.find('textarea', 'Why is this cancelled'), 'Not needed');
    await view.update({ task: { ...handingIn, ...extra } });
    expect(view.lines()).toEqual(['Handing in']);
    // It failed, say: what was written to cancel the task is still there.
    await view.update({ task: { ...built, ...extra } });
    expect(view.lines()).toEqual([]);
    expect(view.find('textarea', 'Why is this cancelled').value).toBe('Not needed');
    await view.close();
  });

test('a task being cancelled shows one status line, in the form', async () => {
  const server = serve(() => new Promise(() => {}));
  session.me = signedIn();
  session.projectId = 'p1';
  const view = await panel(built);
  await view.click('Cancel this task');
  await view.write(view.find('textarea', 'Why is this cancelled'), 'Not needed');
  await view.click('Cancel task');
  expect(view.lines()).toEqual(['Cancelling']);
  expect(view.page.querySelector('form.cancel .working')).not.toBeNull();
  await view.close();
  server.restore();
  session.me = null;
  session.projectId = null;
});
