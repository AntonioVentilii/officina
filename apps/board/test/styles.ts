import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
