/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import { serve, type SentRequest } from './served';
import type { Run } from '../src/lib/types';

const { default: NewRequest } = await import('../src/lib/components/NewRequest.svelte');
const { default: RunLog } = await import('../src/lib/components/RunLog.svelte');
const { default: TaskDrawer } = await import('../src/lib/components/TaskDrawer.svelte');
const { createRawSnippet } = await import('svelte');
const { page, visited } = await import('./app.svelte.ts');
const { default: Layout } = await import('../src/routes/+layout.svelte');
const { default: MembersPage } = await import('../src/routes/members/+page.svelte');
const { default: SignInPage } = await import('../src/routes/signin/+page.svelte');
const { board } = await import('../src/lib/state/board.svelte.ts');
const { guide } = await import('../src/lib/state/guide.svelte.ts');
const { live: shared } = await import('../src/lib/state/live.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');
const { toasts } = await import('../src/lib/state/toasts.svelte.ts');

const refused = (status: number, error: string) => Response.json({ error }, { status });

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
  eventCount: 1,
  consoleUrl: null,
  result: null
};

let answer: (request: SentRequest) => unknown;
let server: ReturnType<typeof serve>;

beforeEach(() => {
  server = serve((request) => answer(request));
  session.me = signedIn();
  session.projectId = 'p1';
  session.status = 'ready';
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
  session.status = 'loading';
});

describe('a task that cannot load', () => {
  test('says why and loads once tried again', async () => {
    answer = () => refused(503, 'the database is away');
    const view = await mountComponent(TaskDrawer, { number: 1 });
    expect(view.page.querySelector('[role=alert]')?.textContent).toContain('the database is away');
    const inDrawer = () => document.activeElement?.getAttribute('role') === 'dialog';
    view.find('button', 'Try again').focus();
    await view.click('Try again');
    expect(inDrawer()).toBe(true);
    expect(view.find('button', 'Try again')).toBeDefined();
    answer = () => taskDetail({ title: 'Rename settings' });
    view.find('button', 'Try again').focus();
    await view.click('Try again');
    expect(view.page.querySelector('h1')?.textContent).toBe('Rename settings');
    expect(inDrawer()).toBe(true);
    await view.close();
  });

  test('sends someone whose session has ended to sign in', async () => {
    answer = () => refused(401, 'signed out');
    const view = await mountComponent(TaskDrawer, { number: 1 });
    expect(session.status).toBe('signed-out');
    await view.close();
  });
});

describe('a run log that cannot load', () => {
  test('is read again when asked', async () => {
    answer = () => refused(503, 'the database is away');
    const view = await mountComponent(RunLog, { run });
    expect(view.page.textContent).toContain('the database is away');
    const at = '2026-01-01T00:00:00Z';
    answer = ({ path }) => ({
      entries: path.endsWith('after=0')
        ? [{ id: '1', at, kind: 'message', text: 'Reading the plan' }]
        : [],
      cursor: '1',
      more: false
    });
    await view.click('Try again');
    expect(view.page.textContent).toContain('Reading the plan');
    expect(view.page.textContent).not.toContain('the database is away');
    await view.close();
  });
});

/** What a proxy answers in place of the API over HTTP/2: no JSON, and no status text. */
const wordless = () => new Response('', { status: 502 });

test('an answer cut off half way is a load that failed, not an empty task', async () => {
  answer = () => new Response('{"number":1,"tit', { status: 200 });
  const view = await mountComponent(TaskDrawer, { number: 1 });
  expect(view.page.querySelector('[role=alert]')).not.toBeNull();
  expect(view.find('button', 'Try again')).toBeDefined();
  await view.close();
});

describe('an answer without words', () => {
  test('is told as a task that did not load, with a way to try again', async () => {
    answer = wordless;
    const view = await mountComponent(TaskDrawer, { number: 1 });
    expect(view.page.querySelector('[role=alert]')?.textContent).toContain('502');
    expect(view.find('button', 'Try again')).toBeDefined();
    await view.close();
  });

  test('is told as a run log that did not load, not as an empty one', async () => {
    answer = wordless;
    const view = await mountComponent(RunLog, { run });
    expect(view.page.textContent).toContain('502');
    expect(view.page.textContent).not.toContain('No log for this run');
    await view.close();
  });
});

describe('an access log that cannot load', () => {
  beforeEach(() => {
    const [project] = signedIn().projects;
    session.me = signedIn({
      projects: project ? [{ ...project, can: ['see', 'see_runs', 'see_access_log'] }] : []
    });
  });

  test('says why in its own section and loads once tried again', async () => {
    answer = () => refused(503, 'the database is away');
    const view = await mountComponent(MembersPage, {});
    expect(view.page.querySelector('.log [role=alert]')?.textContent).toContain(
      'the database is away'
    );
    answer = () => ({
      events: [{ id: '1', at: '2026-01-01T00:00:00Z', member: 'Bo', text: 'signed in' }]
    });
    await view.click('Try again');
    expect(view.page.querySelector('.log [role=alert]')).toBeNull();
    expect(view.page.querySelector('.log')?.textContent).toContain('Bo signed in');
    await view.close();
  });

  test('sends someone whose session has ended to sign in', async () => {
    answer = () => refused(401, 'sign in first');
    const view = await mountComponent(MembersPage, {});
    expect(session.status).toBe('signed-out');
    await view.close();
  });
});

describe('a session that ended', () => {
  beforeEach(() => {
    answer = () => refused(401, 'sign in first');
  });

  test('is not told as a log that could not load', async () => {
    const view = await mountComponent(RunLog, { run });
    expect(session.status).toBe('signed-out');
    expect(view.page.textContent).not.toContain('sign in first');
    await view.close();
  });

  test('is not told as a request that did not open', async () => {
    const view = await mountComponent(NewRequest, {
      onclose: () => {},
      draft: { title: 'Rename settings', request: 'Say Preferences' }
    });
    view.page.querySelector('form')?.requestSubmit();
    await drawn();
    expect(session.status).toBe('signed-out');
    expect(view.page.querySelector('dialog [role=alert]')).toBeNull();
    await view.close();
  });

  test('takes the request form of the guide away with the page behind it', async () => {
    const { EventSource } = globalThis;
    Object.assign(globalThis, {
      EventSource: class extends browser.EventTarget {
        close() {}
      }
    });
    // The page's board stays as it is: once started, it would go on reading in the tests after.
    const { start } = board;
    board.start = () => {};
    answer = ({ path }) => (path === '/api/me' ? signedIn() : new Promise(() => {}));
    guide.open = true;
    const view = await mountComponent(Layout, {
      children: createRawSnippet<[]>(() => ({ render: () => '<p></p>' }))
    });
    await view.click('Report a bug');
    expect(view.find('button', 'Open request')).toBeDefined();
    answer = () => refused(401, 'sign in first');
    view.page.querySelector('form')?.requestSubmit();
    await drawn();
    expect(page.url.pathname).toBe('/signin');
    expect(view.page.querySelector('dialog')).toBeNull();
    await view.close();
    page.url = new URL('http://localhost/');
    board.start = start;
    Object.assign(globalThis, { EventSource });
  });
});

describe('a session that cannot be read again', () => {
  test('leaves the board as it is and tells who asked', async () => {
    answer = () => refused(503, 'the database is away');
    await expect(session.load()).rejects.toThrow('the database is away');
    expect(session.status).toBe('ready');
    expect(session.me?.member.name).toBe('Ada');
  });

  test('says Officina is unreachable only when nobody is shown yet', async () => {
    session.me = null;
    answer = () => refused(503, 'the database is away');
    await session.load();
    expect(session.status).toBe('error');
  });
});

describe('a sign-in link', () => {
  beforeEach(() => {
    browser.history.replaceState(null, '', '/signin#token');
  });

  afterEach(() => {
    browser.history.replaceState(null, '', '/');
  });

  test('that got no answer from the server can be used again', async () => {
    answer = wordless;
    const view = await mountComponent(SignInPage, {});
    expect(view.page.querySelector('[role=alert]')?.textContent).toContain('502');
    expect(view.page.textContent).not.toContain('Ask an owner for a new link');
    answer = () => signedIn();
    await view.click('Try again');
    const sent = server.requests.filter(({ path }) => path === '/auth/redeem');
    expect(sent.map(({ body }) => body)).toEqual([
      { token: 'token', replace: false },
      { token: 'token', replace: false }
    ]);
    expect(view.page.querySelector('[role=alert]')).toBeNull();
    await view.close();
  });

  test('that was already used says to ask for a new one', async () => {
    answer = ({ path }) =>
      path === '/api/me'
        ? refused(401, 'sign in first')
        : refused(410, 'this sign-in link was already used or has expired');
    const view = await mountComponent(SignInPage, {});
    expect(view.page.textContent).toContain('already used');
    expect(view.page.textContent).toContain('Ask an owner for a new link');
    await view.close();
  });
});

describe('a live stream the server refuses', () => {
  const { EventSource } = globalThis;
  const opened: RefusedStream[] = [];
  /** The stream under test: one of its own, since views other tests drew may still listen to the page's. */
  let live: typeof shared;
  /** A stream the server answers with an error, which closes it for good. */
  class RefusedStream extends browser.EventTarget {
    static readonly CLOSED = 2;
    readonly readyState = RefusedStream.CLOSED;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      super();
      opened.push(this);
    }
    close() {}
  }

  beforeEach(() => {
    Object.assign(globalThis, { EventSource: RefusedStream });
    live = Reflect.construct(shared.constructor, []);
  });

  afterEach(() => {
    live.disconnect();
    opened.length = 0;
    Object.assign(globalThis, { EventSource });
  });

  test('finds out that the session ended, so the board does not stay offline', async () => {
    answer = () => refused(401, 'signed out');
    live.connect();
    opened[0]?.onerror?.();
    await drawn();
    expect(session.status).toBe('signed-out');
  });

  test('refreshes every view once it opens, though it never had before', async () => {
    answer = () => refused(503, 'restarting');
    let refreshes = 0;
    const unsubscribe = live.subscribe(() => refreshes++);
    live.connect();
    opened[0]?.onerror?.();
    live.connect();
    opened[1]?.onopen?.();
    await drawn();
    unsubscribe();
    expect(live.status).toBe('live');
    expect(refreshes).toBe(1);
  });
});

test('a request that did not open says so inside its form, which keeps what was written', async () => {
  answer = () => refused(422, 'the title is taken');
  const view = await mountComponent(NewRequest, {
    onclose: () => {},
    draft: { title: 'Rename settings', request: 'Say Preferences' }
  });
  view.page.querySelector('form')?.requestSubmit();
  await drawn();
  expect(view.page.querySelector('dialog [role=alert]')?.textContent).toBe('the title is taken');
  expect(view.page.querySelector('textarea')?.value).toBe('Say Preferences');
  await view.close();
});

describe('a request form closed before its answer', () => {
  const sent = async () => {
    let reply = (_: Response) => {};
    answer = ({ path }) =>
      path.endsWith('/tasks') ? new Promise<Response>((resolve) => (reply = resolve)) : {};
    let closings = 0;
    const view = await mountComponent(NewRequest, {
      onclose: () => closings++,
      draft: { title: 'Rename settings', request: 'Say Preferences' }
    });
    view.page.querySelector('form')?.requestSubmit();
    await view.close();
    return {
      closings: () => closings,
      reply: async (response: Response) => {
        reply(response);
        await drawn();
      }
    };
  };

  test('says in a toast that it did not open', async () => {
    const { reply } = await sent();
    await reply(refused(422, 'the title is taken'));
    expect(toasts.items.at(-1)?.text).toBe('"Rename settings" was not opened: the title is taken');
  });

  test('leaves the page the person is on by then as it is', async () => {
    visited.length = 0;
    const { reply, closings } = await sent();
    await reply(Response.json({ number: 7 }));
    expect(toasts.items.at(-1)?.text).toBe('Request #7 opened');
    expect([closings(), visited]).toEqual([0, []]);
  });
});
