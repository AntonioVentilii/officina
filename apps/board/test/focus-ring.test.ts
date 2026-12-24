/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { compile } from 'svelte/compiler';
import { contrast } from './contrast';

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

const APP = read('app.css').replace(/@import[^;]+;/g, '');

/** The value the last rule that applies sets, in order: enough where no two rules tie otherwise. */
const lastSet = (css: string, applies: (selector: string) => boolean, property: string) => {
  const { document } = new JSDOM(`<style>${css}</style>`).window;
  const values = [...(document.styleSheets[0]?.cssRules ?? [])].flatMap((rule) =>
    'selectorText' in rule && 'style' in rule && applies(String(rule.selectorText))
      ? [(rule.style as CSSStyleDeclaration).getPropertyValue(property).trim()]
      : []
  );
  return values.filter(Boolean).at(-1);
};

/** A colour of a look and theme as app.css gives it, its variables followed. */
const colour = (look: string, theme: string, value: string): string => {
  const name = /^var\((--[\w-]+)/.exec(value)?.[1];
  if (!name) return value;
  const { document } = new JSDOM(`<html data-look="${look}" data-theme="${theme}"></html>`).window;
  const set = lastSet(
    APP,
    // Colours are set on the page itself, never on a pseudo-element, which jsdom refuses to match.
    (selector) => !selector.includes('::') && document.documentElement.matches(selector),
    name
  );
  if (!set) throw new Error(`${name} is not set in ${look}, ${theme}`);
  return colour(look, theme, set);
};

const SIDEBAR = /<style>([\s\S]*)<\/style>/.exec(read('lib/components/Sidebar.svelte'))?.[1] ?? '';
const PANEL = read('lib/components/action-panel.css');
const PAGE_RING = 'var(--text)';

const LOOKS = ['fucina', 'modernista', 'tecnica'];
const GROUNDS = [
  { name: 'the sidebar', ground: 'var(--nav-bg)', looks: LOOKS, css: SIDEBAR, on: '.sidebar' },
  {
    name: 'the yellow block that waits on you',
    ground: 'var(--accent)',
    looks: ['fucina', 'modernista'],
    css: PANEL,
    on: '.action-panel.next.mine'
  },
  {
    name: "Tecnica's block that waits on you",
    ground: 'var(--panel)',
    looks: ['tecnica'],
    css: PANEL,
    on: "[data-look='tecnica'] .action-panel.next"
  },
  { name: 'the page', ground: 'var(--bg)', looks: LOOKS, css: '', on: '' }
];

describe('the ring round what has the focus', () => {
  for (const { name, ground, looks, css, on } of GROUNDS)
    test(`stands out on ${name}, in every look and theme`, () => {
      const ring = lastSet(css, (selector) => selector === on, '--focus') ?? PAGE_RING;
      for (const look of looks)
        for (const theme of ['light', 'dark'])
          // The least WCAG asks of a focus indicator (1.4.11).
          expect(
            contrast(colour(look, theme, ring), colour(look, theme, ground))
          ).toBeGreaterThanOrEqual(3);
    });

  test('stands out round a preview on the yellow block, and round a link inside it', () => {
    const preview = compile(read('lib/components/OptionPreview.svelte'), {
      css: 'external',
      cssHash: () => 'scoped'
    }).css?.code;
    const { window } = new JSDOM(`<style>${PANEL}${preview}</style>
      <section class="action-panel next mine">
        <iframe class="sample mock scoped"></iframe>
        <div class="sample scoped"><p><a href="/">A link</a></p></div>
      </section>`);
    const ringOf = (selector: string) => {
      const element = window.document.querySelector(selector);
      if (!element) throw new Error(`nothing is drawn as ${selector}`);
      return window.getComputedStyle(element).getPropertyValue('--focus').trim() || PAGE_RING;
    };
    for (const look of ['fucina', 'modernista'])
      for (const theme of ['light', 'dark'])
        for (const [selector, ground] of [
          ['iframe', 'var(--accent)'],
          ['div.sample', 'var(--accent)'],
          ['a', 'var(--panel)']
        ] as const)
          expect(
            contrast(colour(look, theme, ringOf(selector)), colour(look, theme, ground)),
            `${selector} in ${look}, ${theme}`
          ).toBeGreaterThanOrEqual(3);
  });

  test('is drawn round the search box, whose input has none of its own', () => {
    expect(read('lib/components/BoardToolbar.svelte')).toMatch(
      /\.search:focus-within \{\s+outline: 2px solid/
    );
  });
});
