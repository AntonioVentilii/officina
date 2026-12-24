/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { proposedLearning } from './fixtures';
import { serve } from './served';
import type { Run } from '../src/lib/types';

const { default: LearningDecide } = await import('../src/lib/components/LearningDecide.svelte');
const { default: RunLog } = await import('../src/lib/components/RunLog.svelte');
const { flipMs } = await import('../src/lib/motion.ts');
const { look } = await import('../src/lib/state/look.svelte.ts');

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
  startedAt: '2026-01-01T00:00:00Z',
  finishedAt: null,
  eventCount: 2,
  consoleUrl: null,
  result: null
};

const { matchMedia } = globalThis;
const { animate, scrollTo } = browser.Element.prototype;
let durations: unknown[] = [];

/** The person's system setting, as the browser reports it. */
const wantsLessMotion = (matches: boolean) => {
  globalThis.matchMedia = (query) => ({
    ...matchMedia(query),
    matches: matches && query === '(prefers-reduced-motion: reduce)'
  });
};

beforeEach(() => {
  durations = [];
  browser.Element.prototype.animate = function (frames, options) {
    durations.push(typeof options === 'object' ? options.duration : options);
    return animate.call(this, frames, options);
  };
});

afterEach(() => {
  globalThis.matchMedia = matchMedia;
  Object.assign(browser.Element.prototype, { animate, scrollTo });
  look.chosen = null;
});

describe('reduced motion', () => {
  test('stops a card on its way to another column', () => {
    look.chosen = 'fucina';
    wantsLessMotion(false);
    expect(flipMs()).toBe(450);
    wantsLessMotion(true);
    expect(flipMs()).toBe(0);
  });

  test('swaps the buttons of a learning at once', async () => {
    const reject = async () => {
      const view = await mountComponent(LearningDecide, {
        learning: proposedLearning(),
        work: null,
        opensPullRequest: false,
        sent: null
      });
      await view.click('Reject');
      await view.close();
      return durations.filter(Boolean);
    };
    wantsLessMotion(true);
    expect(await reject()).toEqual([]);
    wantsLessMotion(false);
    expect(await reject()).not.toEqual([]);
  });

  test("takes a run's log to its newest line at once", async () => {
    /** How the log scrolls to each of the two pages it reads. */
    const scrolls = async () => {
      const behaviors: unknown[] = [];
      browser.Element.prototype.scrollTo = (options?: ScrollToOptions | number) => {
        behaviors.push(typeof options === 'object' ? options.behavior : options);
      };
      const server = serve(({ path }) => {
        const first = path.endsWith('after=0');
        return {
          entries: [{ id: first ? '1' : '2', at: run.startedAt, kind: 'message', text: 'Reading' }],
          cursor: first ? '1' : '2',
          more: first
        };
      });
      const view = await mountComponent(RunLog, { run });
      await drawn();
      server.restore();
      await view.close();
      return behaviors;
    };
    wantsLessMotion(true);
    expect(await scrolls()).toEqual(['auto', 'auto']);
    wantsLessMotion(false);
    expect(await scrolls()).toEqual(['auto', 'smooth']);
  });
});
