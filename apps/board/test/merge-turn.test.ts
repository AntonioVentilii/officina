/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { mountComponent } from './components';
import { taskDetail } from './fixtures';

const { look } = await import('../src/lib/state/look.svelte.ts');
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

test('Tecnica tags a merge that waits on the viewer, as it tags the other panels', async () => {
  const { current } = look;
  look.current = 'tecnica';
  const tag = async (me: boolean) => {
    const view = await mountComponent(ActionPanel, {
      task: taskDetail({
        stage: 'merging',
        waitingOn: { kind: 'github', label: 'Merge on GitHub', me }
      }),
      onchanged: async () => true,
      onwatch: () => {}
    });
    const words = view.page.querySelector('.action-panel .you-word')?.textContent;
    await view.close();
    return words;
  };
  expect(await tag(true)).toBe('Your turn');
  expect(await tag(false)).toBeUndefined();
  look.current = current;
});
