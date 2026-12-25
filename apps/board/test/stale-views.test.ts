/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test, setSystemTime } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import { serve, type SentRequest } from './served';
import type { LiveEvent } from '../src/lib/live-events';
import type { MemberActivity, Project, Run, TaskDetail } from '../src/lib/types';

const { page } = await import('./app.svelte.ts');
const { default: ActionPanel } = await import('../src/lib/components/ActionPanel.svelte');
const { default: Checklist } = await import('../src/lib/components/Checklist.svelte');
const { default: ModelForce } = await import('../src/lib/components/ModelForce.svelte');
const { default: RunLog } = await import('../src/lib/components/RunLog.svelte');
const { default: TaskDrawer } = await import('../src/lib/components/TaskDrawer.svelte');
const { default: TaskPlan } = await import('../src/lib/components/TaskPlan.svelte');
const { default: ConnectPage } = await import('../src/routes/connect/+page.svelte');
const { default: MembersPage } = await import('../src/routes/members/+page.svelte');
const { default: SignInPage } = await import('../src/routes/signin/+page.svelte');
const { receive, settle, unsettle } = await import('../src/lib/motion.ts');
const { board } = await import('../src/lib/state/board.svelte.ts');
const { clock } = await import('../src/lib/state/clock.svelte.ts');
const { live } = await import('../src/lib/state/live.svelte.ts');
const { look } = await import('../src/lib/state/look.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');

/** How many requests went to an address with this in it. */
const asked = (part: string) =>
  server.requests.filter((request) => request.path.includes(part)).length;

type View = Awaited<ReturnType<typeof mountComponent>>;

let answer: (request: SentRequest) => unknown;
let server: ReturnType<typeof serve>;

beforeEach(() => {
  server = serve((request) => answer(request));
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
  board.members = [];
  page.url = new URL('http://localhost/');
  browser.history.replaceState(null, '', '/');
});

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id,
  repo: `octo/${id}`,
  role: 'owner',
  domains: [],
  look: 'modernista',
  can: ['see', 'see_runs'],
  interviews: null,
  ...extra
});

test('reading the session again keeps the project on screen, whatever another tab picked', async () => {
  const me = signedIn({ projects: [project('p1'), project('p2')] });
  localStorage.setItem('officina.project', 'p2');
  answer = () => me;
  await session.load();
  expect(session.projectId).toBe('p1');
  localStorage.removeItem('officina.project');
});

test('the plan follows a new version, unless an older one was picked', async () => {
  const spec = (version: number) => ({
    version,
    split: false,
    body: `Plan ${version}`,
    author: 'Spec writer',
    at: '2026-01-01T00:00:00Z'
  });
  const view = await mountComponent(TaskPlan, { specs: [spec(1), spec(2)], version: null });
  const drawnPlan = () => view.page.querySelector('.spec')?.textContent?.trim();
  await view.click('v1');
  await view.click('v2');
  await view.update({ specs: [spec(1), spec(2), spec(3)] });
  expect(drawnPlan()).toBe('Plan 3');
  await view.click('v2');
  await view.update({ specs: [spec(1), spec(2), spec(3), spec(4)] });
  expect(drawnPlan()).toBe('Plan 2');
  await view.close();
});

test('a refused change of model leaves the select on the model the task has', async () => {
  answer = () => Response.json({ error: 'not now' }, { status: 409 });
  const view = await mountComponent(ModelForce, {
    task: taskDetail({
      actions: ['force_model'],
      forcedModel: { tier: 'opus', label: 'Opus' },
      modelTiers: [
        { tier: 'haiku', label: 'Haiku' },
        { tier: 'opus', label: 'Opus' }
      ]
    }),
    onchanged: async () => true
  });
  const select = view.page.querySelector('select');
  expect(select?.value).toBe('opus');
  if (select) select.value = 'haiku';
  select?.dispatchEvent(new browser.Event('change', { bubbles: true }));
  await drawn();
  expect(server.requests).toHaveLength(1);
  expect(select?.value).toBe('opus');
  await view.close();
});

test('a notice marked as read stays away when an older refresh lands after it', async () => {
  session.me = signedIn({ projects: [project('p1', { can: ['see'] })] });
  const at = '2026-01-01T00:00:00Z';
  const notice = { id: 'n1', kind: 'invite_accepted', text: 'Bo joined', createdAt: at };
  let read = false;
  let hold: Promise<unknown> = Promise.resolve();
  answer = async ({ path }) => {
    if (path.endsWith('/read')) read = true;
    const notifications = read ? [] : [notice];
    if (path.endsWith('/board')) await hold;
    return { tasks: [], roleLabels: {}, notifications };
  };
  board.start('p1');
  await drawn();
  expect(board.notices).toHaveLength(1);

  const release = Promise.withResolvers<unknown>();
  hold = release.promise;
  const older = board.refresh();
  await drawn();
  hold = Promise.resolve();
  await board.dismiss('n1');
  release.resolve(null);
  await older;
  expect(board.notices).toHaveLength(0);
});

describe('a run log', () => {
  const at = '2026-01-01T00:00:00Z';
  const run: Run = {
    id: 'r1',
    taskNumber: 1,
    taskTitle: 'Rename settings',
    role: 'builder',
    label: 'Builder',
    agentVersion: 1,
    stage: 'building',
    status: 'running',
    model: null,
    costCents: null,
    tokens: null,
    startedAt: null,
    finishedAt: null,
    eventCount: 1,
    consoleUrl: null,
    result: null
  };

  test('is read once when it opens, and a call left without a result runs only while the run does', async () => {
    answer = ({ path }) => ({
      entries: path.endsWith('after=0')
        ? [{ id: '1', at, kind: 'tool', name: 'bash', summary: 'ls' }]
        : [],
      cursor: '1',
      more: false
    });
    const view = await mountComponent(RunLog, { run });
    expect(asked('/log?after=')).toBe(1);
    expect(view.page.querySelector('[aria-label=Running]')).not.toBeNull();
    await view.update({ run: { ...run, status: 'failed' } });
    expect(view.page.querySelector('[aria-label=Running]')).toBeNull();
    await view.close();
  });
});

test('how long ago an item was checked moves on with the clock', async () => {
  const { now } = clock;
  const at = new Date(now - 60_000).toISOString();
  const view = await mountComponent(Checklist, {
    path: '/checks',
    onchanged: () => {},
    beforeAfter: [],
    view: {
      checklist: ['Open the page'],
      userVisible: true,
      headSha: 'abc',
      checks: [{ item: 0, outcome: 'ok', outcomeLabel: 'Works', by: 'Ada', evidence: '', at }],
      outcomes: [],
      canCheck: false
    }
  });
  expect(view.page.textContent).toContain('1 minute ago');
  // The whole clock, or its own tick would put the old time back meanwhile.
  setSystemTime(now + 60_000);
  clock.now = Date.now();
  await drawn();
  expect(view.page.textContent).toContain('2 minutes ago');
  setSystemTime();
  clock.now = Date.now();
  await view.close();
});

test('"Still open" goes away once nothing is', async () => {
  const checking = (outcome: string): TaskDetail =>
    taskDetail({
      stage: 'verifying',
      actions: ['approve'],
      checklist: {
        checklist: ['Open the page'],
        userVisible: true,
        headSha: 'abc',
        checks: [{ item: 0, outcome, outcomeLabel: outcome, by: 'Ada', evidence: '', at: '' }],
        outcomes: [],
        canCheck: false
      }
    });
  const view = await mountComponent(ActionPanel, {
    task: checking('partly'),
    onchanged: async () => true,
    onwatch: () => {}
  });
  await view.click('Looks good');
  expect(view.page.textContent).toContain('Still open: 1 partly');
  await view.update({ task: checking('ok') });
  expect(view.page.textContent).not.toContain('Still open');
  expect(view.find('button', 'Looks good')).toBeDefined();
  await view.close();
});

test('the cards of the project just opened appear, as at the first load', () => {
  look.chosen = 'fucina';
  const arrival = (key: number) => receive(document.createElement('div'), { key })().duration;
  settle();
  expect(arrival(1)).toBeGreaterThan(0);
  unsettle();
  expect(arrival(2)).toBe(0);
  look.chosen = null;
});

describe('the members page', () => {
  const member = (id: string, name: string): MemberActivity => ({
    id,
    name,
    role: 'contributor',
    domains: [],
    firstSignedInAt: null,
    link: null,
    lastSeenAt: null,
    claudeConnected: false,
    invitable: true,
    renamable: false
  });
  const invites = (view: View) =>
    [...view.page.querySelectorAll<HTMLButtonElement>('.row > button')].map(
      (button) => button.disabled
    );

  test('keeps a button off until its own link is made, whichever is made first', async () => {
    const waiting = new Map<string, () => void>();
    answer = async ({ path }) => {
      if (!path.endsWith('/link')) return {};
      await new Promise<void>((resolve) => waiting.set(path, resolve));
      return { url: 'https://x', validDays: 7 };
    };
    const { refresh } = board;
    board.refresh = async () => true;
    board.members = [member('m1', 'Ada'), member('m2', 'Bo')];
    const view = await mountComponent(MembersPage, {});
    for (const button of view.page.querySelectorAll<HTMLButtonElement>('.row > button')) {
      button.click();
      await drawn();
    }
    expect(invites(view)).toEqual([true, true]);
    waiting.get('/api/projects/p1/members/m1/link')?.();
    await drawn();
    expect(invites(view)).toEqual([false, true]);
    waiting.get('/api/projects/p1/members/m2/link')?.();
    await drawn();
    board.refresh = refresh;
    await view.close();
  });

  test('a link stops being offered once the member signed in with it', async () => {
    answer = ({ path }) => (path.endsWith('/link') ? { url: 'https://x', validDays: 7 } : {});
    const { refresh } = board;
    board.refresh = async () => true;
    board.members = [member('m1', 'Ada')];
    const view = await mountComponent(MembersPage, {});
    view.page.querySelector<HTMLButtonElement>('.row > button')?.click();
    await drawn();
    expect(view.page.querySelector<HTMLInputElement>('.fresh input')?.value).toBe('https://x');
    board.members = [{ ...member('m1', 'Ada'), invitable: false }];
    await drawn();
    expect(view.page.querySelector('.fresh')).toBeNull();
    board.refresh = refresh;
    await view.close();
  });

  test('a link stops being offered once another one replaced it', async () => {
    const pending = (createdAt: string) => ({
      ...member('m1', 'Ada'),
      link: {
        state: 'pending' as const,
        createdAt,
        expiresAt: '2100-01-01T00:00:00Z',
        usedAt: null
      }
    });
    answer = ({ path }) =>
      path.endsWith('/link')
        ? { url: 'https://x', validDays: 7, madeAt: '2026-01-01T10:00:00Z' }
        : {};
    const { refresh } = board;
    board.refresh = async () => false;
    board.members = [pending('2026-01-01T09:00:00Z')];
    const view = await mountComponent(MembersPage, {});
    view.page.querySelector<HTMLButtonElement>('.row > button')?.click();
    await drawn();
    expect(view.page.querySelector<HTMLInputElement>('.fresh input')?.value).toBe('https://x');
    board.members = [pending('2026-01-01T10:00:00Z')];
    await drawn();
    expect(view.page.querySelector('.fresh')).not.toBeNull();
    board.members = [pending('2026-01-01T10:05:00Z')];
    await drawn();
    expect(view.page.querySelector('.fresh')).toBeNull();
    board.refresh = refresh;
    await view.close();
  });

  test('reads the access log again once a link is sent, which has its own line there', async () => {
    session.me = signedIn({
      projects: [project('p1', { can: ['see', 'see_runs', 'see_access_log'] })]
    });
    board.members = [member('m1', 'Ada')];
    answer = ({ path }) =>
      path.endsWith('/link') ? { url: 'https://x', validDays: 7 } : { events: [] };
    const { refresh } = board;
    board.refresh = async () => true;
    const view = await mountComponent(MembersPage, {});
    const read = asked('/access-log');
    view.page.querySelector<HTMLButtonElement>('.row > button')?.click();
    await drawn();
    expect(asked('/access-log')).toBe(read + 1);
    board.refresh = refresh;
    await view.close();
  });

  test('keeps the access log on screen while it is read again', async () => {
    session.me = signedIn({
      projects: [project('p1', { can: ['see', 'see_runs', 'see_access_log'] })]
    });
    const events = [{ id: '1', at: '2026-01-01T00:00:00Z', member: 'Bo', text: 'signed in' }];
    answer = () => ({ events });
    const listeners: Parameters<typeof live.subscribe>[0][] = [];
    const { subscribe } = live;
    live.subscribe = (listener) => {
      listeners.push(listener);
      return () => {};
    };
    const view = await mountComponent(MembersPage, {});
    expect(view.page.textContent).toContain('signed in');
    answer = () => new Promise(() => {});
    for (const listener of listeners) listener({ kind: 'members', projectId: 'p1' });
    await drawn();
    expect(asked('/access-log')).toBe(2);
    expect(view.page.textContent).toContain('signed in');
    live.subscribe = subscribe;
    await view.close();
  });
});

/** Mounts a view with a live connection of its own, whose events `tell` sends. */
const listening = async (
  mount: () => Promise<View>,
  use: (view: View, tell: (event: LiveEvent) => Promise<void>) => Promise<void>
) => {
  const listeners: Parameters<typeof live.subscribe>[0][] = [];
  const { subscribe } = live;
  live.subscribe = (listener) => {
    listeners.push(listener);
    return () => {};
  };
  const view = await mount();
  await drawn();
  await use(view, async (event) => {
    for (const listener of listeners) listener(event);
    // Past the wait that gathers a burst of events.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await drawn();
  });
  live.subscribe = subscribe;
  await view.close();
};

test('a ready task is read again when another task changes, a task at work only on its own', async () => {
  let task = taskDetail({ stage: 'ready' });
  answer = () => task;
  await listening(
    () => mountComponent(TaskDrawer, { number: 1 }),
    async (_view, tell) => {
      expect(asked('/tasks/1')).toBe(1);
      await tell({ kind: 'task', projectId: 'p1', number: 3 });
      expect(asked('/tasks/1')).toBe(2);
      task = taskDetail({ stage: 'building' });
      await tell({ kind: 'task', projectId: 'p1', number: 1 });
      await tell({ kind: 'task', projectId: 'p1', number: 3 });
      expect(asked('/tasks/1')).toBe(3);
    }
  );
});

describe('the connect page', () => {
  const request = 'http://localhost/connect?client_id=c1';

  test('leaves the request behind for the list of apps when the menu leads there', async () => {
    page.url = new URL(request);
    answer = ({ path }) =>
      path.includes('authorization')
        ? { client: 'Claude', returnsTo: 'claude.ai', member: 'Ada', projects: [] }
        : { grants: [] };
    const view = await mountComponent(ConnectPage, {});
    expect(view.page.textContent).toContain('wants to use Officina as Ada');
    page.url = new URL('http://localhost/connect');
    await drawn();
    expect(view.page.textContent).toContain('No app can act for you');
    expect(view.page.textContent).not.toContain('wants to use Officina');
    await view.close();
  });

  test('keeps the error a request came with when the list left behind answers', async () => {
    page.url = new URL('http://localhost/connect');
    let list = () => {};
    answer = () => new Promise((resolve) => (list = () => resolve({ grants: [] })));
    const view = await mountComponent(ConnectPage, {});
    page.url = new URL('http://localhost/connect?error=unknown_client');
    await drawn();
    list();
    await drawn();
    expect(view.page.querySelector('[role=alert]')?.textContent).toContain('not registered');
    await view.close();
  });

  test('tries again when the API was away, never when the app asked for something wrong', async () => {
    page.url = new URL('http://localhost/connect');
    answer = () => Response.json({ error: 'the database is away' }, { status: 503 });
    const list = await mountComponent(ConnectPage, {});
    expect(list.page.querySelector('[role=alert]')?.textContent).toBe('the database is away');
    answer = () => ({ grants: [] });
    await list.click('Try again');
    expect(list.page.textContent).toContain('No app can act for you');
    await list.close();

    page.url = new URL(request);
    answer = () => Response.json({ error: 'unknown_client' }, { status: 400 });
    const wrong = await mountComponent(ConnectPage, {});
    expect(wrong.page.textContent).toContain('Go back to the app');
    expect(wrong.page.querySelector('button')).toBeNull();
    await wrong.close();
  });
});

describe('the sign-in page', () => {
  test('says it is signing in while a link pasted into it is used', async () => {
    answer = () => ({ github: false });
    const view = await mountComponent(SignInPage, {});
    expect(view.page.textContent).toContain('Sign in with the link');
    answer = () => new Promise(() => {});
    browser.history.replaceState(null, '', '/signin#token');
    browser.dispatchEvent(new browser.Event('hashchange'));
    await drawn();
    expect(view.page.textContent).toContain('Signing you in');
    await view.close();
  });
});
