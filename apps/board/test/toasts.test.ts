// The board's own types are the browser's; its tests run under Bun.
/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { compileModule } from 'svelte/compiler';

const strip = new Bun.Transpiler({ loader: 'ts' });
const client = new URL('../node_modules/svelte/src/index-client.js', import.meta.url).href;

/** Runes compiled for the browser, as Vite does: Bun resolves Svelte to its server half, which runs no effect. */
Bun.plugin({
  name: 'runes',
  setup(build) {
    build.module('svelte', async () => ({ exports: await import(client), loader: 'object' }));
    build.onLoad({ filter: /\.svelte\.ts$/ }, ({ path }) => ({
      contents: compileModule(strip.transformSync(readFileSync(path, 'utf8')), {
        filename: path,
        generate: 'client'
      }).js.code,
      loader: 'js'
    }));
  }
});

test('an effect that shows a toast shows it once', async () => {
  const { flushSync } = await import('svelte');
  const { inEffect } = await import('./effect.svelte');
  const { toasts } = await import('../src/lib/state/toasts.svelte');
  const stop = inEffect(() => toasts.show('ok', 'GitHub connected as @ada'));
  flushSync();
  expect(toasts.items.map((item) => item.text)).toEqual(['GitHub connected as @ada']);
  stop();
});
