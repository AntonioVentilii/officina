/// <reference types="bun" />
import { afterEach, expect, test } from 'bun:test';
import { drawn, mountComponent } from './components';
import { taskDetail } from './fixtures';

const { default: BoardToolbar } = await import('../src/lib/components/BoardToolbar.svelte');
const { board } = await import('../src/lib/state/board.svelte.ts');

afterEach(() => {
  board.tasks = [];
});

test('the closed column can be hidden again in a project where nothing is closed', async () => {
  board.tasks = [taskDetail({ stage: 'declined' })];
  const view = await mountComponent(BoardToolbar, {
    filter: { query: '', onlyMine: false, lanes: [], showClosed: false },
    onrequest: () => {}
  });
  await view.click('Show closed');
  board.tasks = [taskDetail()];
  await drawn();
  await view.click('Hide closed');
  expect(view.page.textContent).not.toContain('closed');
  await view.close();
});
