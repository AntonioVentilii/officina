/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { drawn, mountComponent } from './components';
import { serve } from './served';

const { createRawSnippet } = await import('svelte');
const { default: Layout } = await import('../src/routes/+layout.svelte');
const { look } = await import('../src/lib/state/look.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');

let server: ReturnType<typeof serve>;

beforeEach(() => {
  server = serve(() => new Promise(() => {}));
  document.head.innerHTML = `
    <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#111111" />
    <style>
      :root[data-look='modernista'] body { background-color: rgb(1, 1, 1); }
      :root[data-look='tecnica'] body { background-color: rgb(2, 2, 2); }
    </style>`;
});

afterEach(() => {
  server.restore();
  document.head.innerHTML = '';
  look.chosen = null;
  session.status = 'loading';
});

test("the browser's bar takes the colour of the look on screen", async () => {
  const bars = () =>
    [...document.querySelectorAll('meta[name="theme-color"]')].map((bar) =>
      bar.getAttribute('content')
    );
  look.chosen = 'modernista';
  const view = await mountComponent(Layout, {
    children: createRawSnippet<[]>(() => ({ render: () => '<p></p>' }))
  });
  expect(bars()).toEqual(['rgb(1, 1, 1)', 'rgb(1, 1, 1)']);
  look.chosen = 'tecnica';
  await drawn();
  expect(bars()).toEqual(['rgb(2, 2, 2)', 'rgb(2, 2, 2)']);
  await view.close();
});

test("Tecnica draws the menu's Guide button as it draws the pages beside it", () => {
  const source = readFileSync(
    new URL('../src/lib/components/SidebarNav.svelte', import.meta.url),
    'utf8'
  );
  const selectors = [
    ...source.matchAll(/:global\(\[data-look='tecnica'\]\) \.nav (a|button)[,\s]/g)
  ];
  const named = (tag: string) => selectors.filter(([, found]) => found === tag).length;
  expect(named('a')).toBeGreaterThan(0);
  expect(named('button')).toBe(named('a'));
});
