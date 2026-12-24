/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { drawn, mountComponent } from './components';
import { serve } from './served';

const { default: Checklist } = await import('../src/lib/components/Checklist.svelte');

test("recording one check leaves another item's form open, with what is typed in it", async () => {
  let recorded = () => {};
  const server = serve(
    () => new Promise((resolve) => (recorded = () => resolve({ recorded: true })))
  );
  const view = await mountComponent(Checklist, {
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
  });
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
