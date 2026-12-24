/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { browser, mountComponent } from './components';
import { proposedLearning } from './fixtures';

const { default: LearningDecide } = await import('../src/lib/components/LearningDecide.svelte');
const { flipMs } = await import('../src/lib/motion.ts');
const { look } = await import('../src/lib/state/look.svelte.ts');

const { matchMedia } = globalThis;
const { animate } = browser.Element.prototype;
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
  browser.Element.prototype.animate = animate;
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
});
