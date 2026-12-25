/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import type { TaskDetail } from '../src/lib/types';

const { default: TaskCard } = await import('../src/lib/components/TaskCard.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

beforeEach(() => {
  session.me = signedIn();
});

afterEach(() => {
  session.me = null;
});

/** The line of a card that says what the task waits for, and whether it is the yellow one. */
const lineOf = async (extra: Partial<TaskDetail>) => {
  const view = await mountComponent(TaskCard, { card: taskDetail(extra), repo: null, now: 0 });
  const line = view.page.querySelector('.you, .waiting');
  const said = {
    yellow: line?.classList.contains('you'),
    words: line?.textContent?.replace(/\s+/g, ' ').trim()
  };
  await view.close();
  return said;
};

const question = {
  question: 'Which name?',
  askedOf: 'you',
  needs: [],
  options: [],
  version: 3,
  handTo: []
};

test('a task merged before anyone checked it asks for a decision, not for an answer', async () => {
  const label = 'Merged on GitHub before verification: an owner decides';
  const held = {
    blocked: question,
    mergedEarlyHold: true,
    waitingOn: { kind: 'people', label, me: true }
  } as const;
  expect(await lineOf(held)).toEqual({ yellow: true, words: `You${label}` });
  expect((await lineOf({ ...held, mergedEarlyHold: false })).words).toContain(
    'answer the question'
  );
});

test('a finished task the learner looks back at says who is at work', async () => {
  const learner = {
    stage: 'done',
    running: [{ role: 'learner', label: 'Learner' }],
    waitingOn: { kind: 'nobody', label: 'done', me: false }
  } as const;
  expect(await lineOf(learner)).toEqual({ yellow: false, words: 'Learner at work' });
  const label = 'Merge the learning pull request';
  const yours = { ...learner, waitingOn: { kind: 'people', label, me: true } } as const;
  expect(await lineOf(yours)).toEqual({ yellow: true, words: `You${label}` });
});
