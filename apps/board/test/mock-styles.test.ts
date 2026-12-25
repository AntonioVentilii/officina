/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { mountComponent } from './components';

const { default: OptionPreview } = await import('../src/lib/components/OptionPreview.svelte');

/** What the frame of an HTML mock holds after the board's own policy and style. */
const drawn = async (body: string) => {
  const view = await mountComponent(OptionPreview, {
    label: 'Preview of option A',
    preview: { kind: 'html' as const, body }
  });
  const held = view.page.querySelector('iframe')?.getAttribute('srcdoc');
  await view.close();
  return held?.slice(held.indexOf('</style>') + '</style>'.length);
};

test('a mock keeps its styles, wherever it writes them', async () => {
  const style = '<style>.a{color:red}</style>';
  const text = '<div class="a">hi</div>';
  expect(await drawn(style + text)).toBe(style + text);
  expect(await drawn(text + style)).toBe(text + style);
});

test('a mock that opens with a style still loses its scripts and forms', async () => {
  expect(await drawn('<style>.a{}</style><script>go()</script><form>hi</form>')).toBe(
    '<style>.a{}</style>hi'
  );
});
