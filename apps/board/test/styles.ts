import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { compile } from 'svelte/compiler';

/**
 * The CSS of a file under `src`, without its imports. A component's is compiled as `mountComponent`
 * compiles it, so its scoped rules find what was mounted.
 */
export const stylesOf = (path: string): string => {
  const filename = fileURLToPath(new URL(`../src/${path}`, import.meta.url));
  const source = readFileSync(filename, 'utf8');
  return path.endsWith('.svelte')
    ? (compile(source, { filename, css: 'external' }).css?.code ?? '')
    : source.replace(/@import[^;]+;/g, '');
};

/**
 * The colours a piece of the board is drawn in, in one look and theme, as `#rrggbb` or a keyword.
 * jsdom settles which rule wins but leaves its variable to follow. A token takes its value where it
 * is set, so what it names is read from there up.
 */
export const coloursIn = (html: string, css: string, look: string, theme: string) => {
  const { window } = new JSDOM(
    `<html data-look="${look}" data-theme="${theme}"><style>${css}</style>${html}</html>`
  );
  const read = (element: Element, name: string) =>
    window.getComputedStyle(element).getPropertyValue(name).trim();
  const follow = (value: string, from: Element): string => {
    const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
    if (!name) return value;
    const set = read(from, name);
    let owner = from;
    while (owner.parentElement && read(owner.parentElement, name) === set)
      owner = owner.parentElement;
    return follow(set, owner);
  };
  return (selector: string, property: string): string => {
    const element = window.document.querySelector(selector);
    if (!element) throw new Error(`nothing is drawn as ${selector}`);
    return follow(
      property.startsWith('--') ? `var(${property})` : read(element, property),
      element
    );
  };
};
