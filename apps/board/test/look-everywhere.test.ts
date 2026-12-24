/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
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

test("the browser's bar has the colour of the saved look and theme before the board runs", async () => {
  const shell = readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  // It reads the page's colour from the styles, so it runs once they are there.
  expect(shell.indexOf('prepaint.js')).toBeGreaterThan(shell.indexOf('</style>'));
  const { document: board, localStorage: storage, getComputedStyle: styleOf } = globalThis;
  const barsWith = async (saved: Record<string, string>) => {
    const { window: page } = new JSDOM(shell, { url: 'http://localhost/' });
    for (const [key, value] of Object.entries(saved)) page.localStorage.setItem(key, value);
    Object.assign(globalThis, {
      document: page.document,
      localStorage: page.localStorage,
      getComputedStyle: page.getComputedStyle.bind(page)
    });
    try {
      // Named apart each time: a module runs only once under the same name.
      const script = `../static/prepaint.js?${Object.values(saved).join('-')}`;
      await import(script);
    } finally {
      Object.assign(globalThis, {
        document: board,
        localStorage: storage,
        getComputedStyle: styleOf
      });
    }
    return [...page.document.querySelectorAll('meta[name="theme-color"]')].map((bar) =>
      bar.getAttribute('content')
    );
  };
  const tecnica = await barsWith({ 'officina.look': 'tecnica', 'officina.theme': 'light' });
  expect(tecnica).toEqual(['rgb(237, 239, 235)', 'rgb(237, 239, 235)']);
  const nothingSaved = await barsWith({});
  expect(nothingSaved).toEqual(['rgb(21, 18, 27)', 'rgb(21, 18, 27)']);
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
