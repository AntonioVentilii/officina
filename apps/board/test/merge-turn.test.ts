/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { mountComponent } from './components';
import { taskDetail } from './fixtures';

const { default: ActionPanel } = await import('../src/lib/components/ActionPanel.svelte');

test('a merge is drawn as waiting on whoever may merge, and on nobody else', async () => {
  const waitsOn = async (me: boolean) => {
    const view = await mountComponent(ActionPanel, {
      task: taskDetail({
        stage: 'merging',
        waitingOn: { kind: 'github', label: 'Merge on GitHub', me }
      }),
      onchanged: async () => true,
      onwatch: () => {}
    });
    const mine = view.page.querySelector('.action-panel')!.classList.contains('mine');
    await view.close();
    return mine;
  };
  expect(await waitsOn(true)).toBe(true);
  expect(await waitsOn(false)).toBe(false);
});
