/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { browser } from './components';

const { guide } = await import('../src/lib/state/guide.svelte.ts');

const { setItem } = browser.Storage.prototype;

beforeEach(() => {
  browser.Storage.prototype.setItem = () => {
    throw new Error('refused');
  };
});

afterEach(() => {
  browser.Storage.prototype.setItem = setItem;
  guide.open = false;
});

test('the guide stays closed for the visit where the browser refuses to remember it', () => {
  guide.showIfNew('m1');
  expect(guide.open).toBe(true);
  guide.close('m1');
  guide.showIfNew('m1');
  expect(guide.open).toBe(false);
  guide.showIfNew('m2');
  expect(guide.open).toBe(true);
});
