/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { browser, mountComponent } from './components';

const { default: NewRequest } = await import('../src/lib/components/NewRequest.svelte');

describe('a dialog', () => {
  test('closes on a click on its backdrop, never on one that began inside it', async () => {
    let closed = 0;
    const view = await mountComponent(NewRequest, { onclose: () => closed++ });
    const dialog = view.page.querySelector('dialog');
    const at = (element: Element | null, type: string) =>
      element?.dispatchEvent(new browser.PointerEvent(type, { bubbles: true }));

    at(view.page.querySelector('textarea'), 'pointerdown');
    at(dialog, 'click');
    expect(closed).toBe(0);

    at(dialog, 'pointerdown');
    at(dialog, 'click');
    expect(closed).toBe(1);
    await view.close();
  });
});
