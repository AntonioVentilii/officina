/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { drawn, mountComponent } from './components';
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

test('a hand-in refused after every board saw it start keeps what was written in its form', async () => {
  let refuse = () => {};
  const refused = Response.json({ error: 'the title does not match' }, { status: 409 });
  const server = serve(() => new Promise((answer) => (refuse = () => answer(refused))));
  session.me = signedIn();
  session.projectId = 'p1';
  const mine = taskDetail({ ...built, actions: ['hand_in', 'hand_back'] });
  const view = await panel(mine);
  await view.click('Hand in the build');
  await view.write(view.find('input', 'feat(scope)'), 'Rename settings');
  await view.write(view.find('textarea', 'pull request template'), 'What changed and why');
  await view.click('Hand in');
  await view.update({ task: handingIn });
  expect(view.page.querySelector('form')).toBeNull();
  refuse();
  await drawn();
  await view.update({ task: mine });
  expect(view.find('input', 'feat(scope)').value).toBe('Rename settings');
  expect(view.find('textarea', 'pull request template').value).toBe('What changed and why');
  await view.close();
  server.restore();
  session.me = null;
  session.projectId = null;
});

test('an action that goes through leaves what was written for another one', async () => {
  const server = serve(() => ({ stage: 'building' }));
  session.me = signedIn();
  session.projectId = 'p1';
  const mine = taskDetail({ ...built, actions: ['hand_in', 'hand_back', 'cancel'] });
  const view = await panel(mine);
  await view.click('Hand in the build');
  await view.write(view.find('textarea', 'pull request template'), 'What changed and why');
  await view.update({ task: { ...built, blocked: question, actions: ['answer', 'cancel'] } });
  await view.write(view.find('textarea', 'Your answer'), 'Preferences');
  await view.click('Cancel this task');
  await view.write(view.find('textarea', 'Why is this cancelled'), 'Not needed');
  await view.click('Answer');
  expect(view.find('textarea', 'Your answer').value).toBe('');
  expect(view.find('textarea', 'Why is this cancelled').value).toBe('Not needed');
  await view.update({ task: mine });
  expect(view.find('textarea', 'pull request template').value).toBe('What changed and why');
  await view.close();
  server.restore();
  session.me = null;
  session.projectId = null;
});

test('the form to send work back hides while the task is paused, and keeps its words', async () => {
  const checking = taskDetail({ stage: 'verifying', actions: ['approve', 'changes', 'cancel'] });
  const view = await panel(checking);
  await view.click('Ask for changes');
  await view.write(view.find('textarea', 'What should change'), 'A shorter title');
  await view.update({ task: { ...checking, paused: true, actions: ['cancel'] } });
  expect(view.page.querySelector('form')).toBeNull();
  await view.update({ task: checking });
  expect(view.find('textarea', 'What should change').value).toBe('A shorter title');
  await view.close();
});
