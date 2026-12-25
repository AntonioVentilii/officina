/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { drawn, mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import { serve } from './served';

const { default: Checklist } = await import('../src/lib/components/Checklist.svelte');
const { default: TaskDrawer } = await import('../src/lib/components/TaskDrawer.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

const props = {
  path: '/checks',
  onchanged: () => {},
  beforeAfter: [],
  view: {
    checklist: ['Open the page', 'Press save'],
    userVisible: true,
    headSha: 'abc',
    checks: [],
    outcomes: [{ value: 'ok', label: 'Works' }],
    canCheck: true
  }
};

test("recording one check leaves another item's form open, with what is typed in it", async () => {
  let recorded = () => {};
  const server = serve(
    () => new Promise((resolve) => (recorded = () => resolve({ recorded: true })))
  );
  const view = await mountComponent(Checklist, props);
  const evidence = () => view.page.querySelector('input.field') as HTMLInputElement;
  const check = async (index: number) => {
    [...view.page.querySelectorAll<HTMLButtonElement>('.item button')][index]?.click();
    await drawn();
  };

  await check(0);
  await view.write(evidence(), 'It opens');
  await view.click('Record');
  await check(1);
  await view.write(evidence(), 'It saves');
  recorded();
  await drawn();
  expect(server.requests.map(({ body }) => body)).toEqual([
    { item: 1, outcome: 'ok', evidence: 'It opens' }
  ]);
  expect(evidence().value).toBe('It saves');
  server.restore();
  await view.close();
});

test("a form is never left under another list's item, nor for someone who may not check", async () => {
  const view = await mountComponent(Checklist, props);
  const forms = () => view.page.querySelectorAll('form').length;
  await view.click('Check');
  expect(forms()).toBe(1);
  await view.update({ view: { ...props.view, canCheck: false } });
  expect(forms()).toBe(0);
  await view.update({ view: props.view });
  expect(forms()).toBe(1);
  // The same build may get a list written anew, when it comes back to its check unchanged.
  await view.update({ view: { ...props.view, checklist: ['Delete the account'] } });
  expect(forms()).toBe(0);
  await view.update({ view: { ...props.view, headSha: 'def' } });
  expect(forms()).toBe(0);
  await view.close();
});

test("the language picked gives way when a new build's checklist does not have it", async () => {
  const row = (locale: string) => ({
    key: 'title',
    locale,
    before: 'Old',
    after: `New ${locale}`
  });
  const view = await mountComponent(Checklist, {
    ...props,
    beforeAfter: [row('en'), row('it')]
  });
  await view.click('it');
  expect(view.page.textContent).toContain('New it');
  await view.update({ beforeAfter: [row('en')] });
  expect(view.page.textContent).toContain('New en');
  await view.close();
});

test('what is typed for a check is still there after a look at another tab', async () => {
  const task = taskDetail({ stage: 'verifying', checklist: props.view });
  const server = serve(() => task);
  session.me = signedIn();
  session.projectId = 'p1';
  const view = await mountComponent(TaskDrawer, { number: task.number });
  await drawn();
  const evidence = () => view.page.querySelector('input.field') as HTMLInputElement;
  await view.click('Check');
  await view.write(evidence(), 'It opens');
  const tab = async (label: string) => {
    [...view.page.querySelectorAll<HTMLButtonElement>('.tab')]
      .find((button) => button.textContent?.includes(label))
      ?.click();
    await drawn();
  };
  await tab('Plan');
  await tab('Summary');
  expect(evidence()?.value).toBe('It opens');
  await view.close();
  server.restore();
  session.me = null;
  session.projectId = null;
});
