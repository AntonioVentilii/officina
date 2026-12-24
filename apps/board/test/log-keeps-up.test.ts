/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { serve } from './served';
import type { Run } from '../src/lib/types';

const { default: RunLog } = await import('../src/lib/components/RunLog.svelte');

const run: Run = {
  id: 'r1',
  taskNumber: 1,
  taskTitle: 'Rename settings',
  role: 'builder',
  label: 'Builder',
  agentVersion: 1,
  stage: 'building',
  status: 'succeeded',
  model: null,
  costCents: null,
  tokens: null,
  startedAt: null,
  finishedAt: null,
  eventCount: 4,
  consoleUrl: null,
  result: null
};

const PAGES = 4;
/** Taller than the log's box by far, so one step of a smooth scroll is never near the end. */
const PAGE_HEIGHT = 5_000;
const { scrollTo } = browser.Element.prototype;

let server: ReturnType<typeof serve>;
let read: number;
/** How far each scroll to the end gets before the next page lands. */
let step: (log: Element) => number;

beforeEach(() => {
  read = 0;
  server = serve(() => {
    read++;
    return {
      entries: [{ id: String(read), at: '2026-01-01T00:00:00Z', kind: 'message', text: 'Reading' }],
      cursor: String(read),
      more: read < PAGES
    };
  });
  const { prototype } = browser.Element;
  Object.defineProperty(prototype, 'scrollHeight', {
    configurable: true,
    get: () => read * PAGE_HEIGHT
  });
  Object.defineProperty(prototype, 'clientHeight', { configurable: true, get: () => 500 });
  prototype.scrollTo = function (this: Element) {
    scrolls++;
    this.scrollTop = step(this);
    this.dispatchEvent(new browser.Event('scroll'));
  };
});

let scrolls = 0;

afterEach(() => {
  scrolls = 0;
  server.restore();
  const { prototype } = browser.Element;
  prototype.scrollTo = scrollTo;
  Reflect.deleteProperty(prototype, 'scrollHeight');
  Reflect.deleteProperty(prototype, 'clientHeight');
});

const openLog = async () => {
  const view = await mountComponent(RunLog, { run });
  for (let page = 0; page < PAGES; page++) await drawn();
  await view.close();
};

test('a log goes on to its newest line while it still scrolls to an earlier one', async () => {
  step = (log) => log.scrollTop + 100;
  await openLog();
  expect(scrolls).toBe(PAGES);
});

test('a log stops following once someone goes back up', async () => {
  // The first page is reached; then the reader goes up while the second is on its way.
  step = (log) => (scrolls === 1 ? log.scrollHeight - log.clientHeight : 100);
  await openLog();
  expect(scrolls).toBe(2);
});
