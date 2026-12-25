/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mountComponent } from './components';
import { proposedLearning, signedIn, taskDetail } from './fixtures';
import { serve } from './served';
import type { Run } from '../src/lib/types';

const { default: LearningDecide } = await import('../src/lib/components/LearningDecide.svelte');
const { default: RunLog } = await import('../src/lib/components/RunLog.svelte');
const { default: RunRow } = await import('../src/lib/components/RunRow.svelte');
const { default: TaskDrawer } = await import('../src/lib/components/TaskDrawer.svelte');
const { default: ConnectPage } = await import('../src/routes/connect/+page.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

type View = Awaited<ReturnType<typeof mountComponent>>;

const spec = { author: 'Ada', body: 'One.', at: '2026-01-01T00:00:00Z', split: false };
const task = taskDetail({
  stage: 'verifying',
  blocked: {
    question: 'Which name?',
    askedOf: 'you',
    needs: [],
    options: [],
    version: 3,
    handTo: []
  },
  specs: [
    { ...spec, version: 1 },
    { ...spec, version: 2 }
  ],
  checklist: {
    checklist: ['Open the page', 'Read the title'],
    beforeAfter: [
      { key: 'title', locale: 'en', before: 'Settings', after: 'Preferences' },
      { key: 'title', locale: 'it', before: 'Impostazioni', after: 'Preferenze' }
    ],
    userVisible: true,
    headSha: 'abc',
    checks: [],
    outcomes: [{ value: 'ok', label: 'OK' }],
    canCheck: true
  },
  modelTiers: [{ tier: 'opus', label: 'Opus' }],
  actions: ['answer', 'close_merged', 'cancel', 'comment']
});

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
  costCents: 40,
  tokens: null,
  startedAt: '2026-01-01T00:00:00Z',
  finishedAt: '2026-01-01T00:01:00Z',
  eventCount: 1,
  consoleUrl: 'https://console.example.com/s/1',
  result: null
};

let server: ReturnType<typeof serve>;

beforeEach(() => {
  server = serve(() => task);
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
});

/** The fields a screen reader reads with no name of their own, only a placeholder that goes away. */
const unnamed = (view: View) =>
  [...view.page.querySelectorAll<HTMLInputElement>('input, textarea, select')]
    .filter((field) => !field.getAttribute('aria-label') && !field.labels?.length)
    .map((field) => field.placeholder || field.outerHTML);

/** The labels that point at something a label cannot name. */
const misplacedLabels = (view: View) =>
  [...view.page.querySelectorAll('label')].filter((label) => !label.control);

/** Each button of a row of choices on screen, and whether it is said to be the chosen one. */
const chosen = (view: View) =>
  Object.fromEntries(
    [...view.page.querySelectorAll('.tab:not(nav .tab, [hidden] .tab)')].map((button) => [
      button.textContent?.trim(),
      button.getAttribute('aria-pressed')
    ])
  );

describe('what a screen reader reads', () => {
  test('every field of a task has a name, on every tab', async () => {
    const view = await mountComponent(TaskDrawer, { number: 1 });
    await view.click('Check: Read the title');
    await view.click('Cancel this task');
    for (const tab of ['Summary', 'Plan', 'Agent runs', 'Activity']) {
      await view.click(tab);
      expect(unnamed(view)).toEqual([]);
      expect(misplacedLabels(view)).toEqual([]);
    }
    await view.close();
  });

  test('a check says its item, whether its form is open, and what the choices are for', async () => {
    const view = await mountComponent(TaskDrawer, { number: 1 });
    const check = view.find('button', 'Check: Read the title');
    expect(check.getAttribute('aria-expanded')).toBe('false');
    await view.click('Check: Read the title');
    expect(check.getAttribute('aria-expanded')).toBe('true');
    expect(view.page.querySelector('[role=radiogroup]')?.getAttribute('aria-label')).toBeTruthy();
    await view.close();
  });

  test('the version and the language shown are said as chosen', async () => {
    const view = await mountComponent(TaskDrawer, { number: 1 });
    expect(chosen(view)).toEqual({ en: 'true', it: 'false' });
    await view.click('Plan');
    expect(chosen(view)).toEqual({ v1: 'false', v2: 'true' });
    await view.close();
  });

  test('a task, a log and the connected apps say that they are loading', async () => {
    server.restore();
    server = serve(() => new Promise(() => {}));
    for (const waiting of [
      await mountComponent(TaskDrawer, { number: 1 }),
      await mountComponent(RunLog, { run }),
      await mountComponent(ConnectPage, {})
    ]) {
      expect(waiting.page.querySelector('[role=img][aria-label=Loading]')).not.toBeNull();
      await waiting.close();
    }
  });

  test('the note of a rejection has a name', async () => {
    const view = await mountComponent(LearningDecide, {
      learning: proposedLearning(),
      work: null,
      opensPullRequest: false,
      sent: null
    });
    await view.click('Reject');
    expect(unnamed(view)).toEqual([]);
    await view.close();
  });

  test("the link to a run's session is not inside the button that opens its log", async () => {
    const view = await mountComponent(RunRow, { run });
    expect(view.page.querySelector('a')?.getAttribute('href')).toBe(run.consoleUrl);
    expect(view.page.querySelector('button a')).toBeNull();
    await view.close();
  });

  test('no step of the track loses its name on a phone, where only the current one shows it', () => {
    const source = readFileSync(
      new URL('../src/lib/components/StageTrack.svelte', import.meta.url),
      'utf8'
    );
    expect(source).not.toContain('display: none');
  });
});

test("a run's tokens are words apart, so a narrow line can break between them", async () => {
  const tokens = { input: 164, output: 72_500, cacheRead: 13_700_000, cacheWrite: 269_000 };
  const view = await mountComponent(RunRow, { run: { ...run, tokens } });
  expect(view.page.querySelector('.tokens')?.textContent?.trim()).toBe(
    '164 in · 72.5K out · 13.7M cache read · 269K cache write'
  );
  await view.close();
});
