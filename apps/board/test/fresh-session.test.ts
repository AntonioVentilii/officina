/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { drawn, mountComponent } from './components';
import { signedIn } from './fixtures';
import { serve, type SentRequest } from './served';
import { LIVE_BURST_MS } from '../src/lib/coalesce';
import type { LiveEvent } from '../src/lib/live-events';
import type { Me, Permission } from '../src/lib/types';

const { board: shared } = await import('../src/lib/state/board.svelte.ts');
const { live } = await import('../src/lib/state/live.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');
const { toasts } = await import('../src/lib/state/toasts.svelte.ts');
const { createRawSnippet } = await import('svelte');
const { default: ConnectPage } = await import('../src/routes/connect/+page.svelte');
const { default: Layout } = await import('../src/routes/+layout.svelte');

/** The member signed in, by this name and with these rights in each of two projects. */
const member = (name: string, can: readonly Permission[]): Me => {
  const [project] = signedIn().projects;
  return signedIn({
    member: { id: 'm1', name, email: 'ada@example.com' },
    projects: project ? ['p2', 'p1'].map((id) => ({ ...project, id, can })) : []
  });
};

/** Who the API says is signed in; it refuses the runs, learnings and members by their rights. */
let me: Me;
const answers = ({ path }: SentRequest): unknown => {
  if (path === '/api/me') return me;
  if (path.endsWith('/board')) return { tasks: [], roleLabels: {} };
  if (path.endsWith('/notifications')) return { notifications: [] };
  if (!me.projects[0]?.can.includes('see_runs'))
    return Response.json({ error: 'only maintainers and owners see this' }, { status: 403 });
  return { runs: [], agents: [], costCents: 0, learnings: [], members: [] };
};

const { subscribe } = live;
let tell: (event: LiveEvent) => Promise<void>;
let answer: (request: SentRequest) => unknown;
let server: ReturnType<typeof serve>;
/** A board of its own, since the page's keeps the project it once started. */
let board: typeof shared;

beforeEach(async () => {
  me = member('Ada', ['see', 'see_runs']);
  answer = answers;
  server = serve((request) => answer(request));
  live.subscribe = (listener) => {
    tell = async (event) => {
      listener(event);
      // Past the wait that lets a burst of events cost one load.
      await new Promise((resolve) => setTimeout(resolve, LIVE_BURST_MS + 10));
      await drawn();
    };
    return () => {};
  };
  session.me = me;
  session.projectId = 'p1';
  session.status = 'ready';
  board = Reflect.construct(shared.constructor, []);
  board.start('p1');
  await drawn();
  server.requests.length = 0;
});

afterEach(() => {
  server.restore();
  live.subscribe = subscribe;
  session.me = null;
  session.projectId = null;
  session.status = 'loading';
});

describe('a change to a member', () => {
  test('shows the new name of the one signed in, on the project they were in', async () => {
    me = member('Ada Byron', ['see', 'see_runs']);
    await tell({ kind: 'members', projectId: 'p1' });
    expect(session.me?.member.name).toBe('Ada Byron');
    expect(session.projectId).toBe('p1');
  });

  test('leaves a board that loads to who may see less since', async () => {
    me = member('Ada', ['see']);
    await tell({ kind: 'members', projectId: 'p1' });
    expect(session.technical).toBe(false);
    expect(board.error).toBeNull();
    expect(server.requests.map(({ path }) => path.split('/').at(-1))).toEqual([
      'me',
      'board',
      'notifications'
    ]);
  });

  test('is read once, not on every change to a task', async () => {
    await tell({ kind: 'task', projectId: 'p1', number: 1 });
    expect(server.requests.some(({ path }) => path === '/api/me')).toBe(false);
  });
});

test('switching project reads what its config says now, and stays on it', async () => {
  me = signedIn({
    ...me,
    projects: me.projects.map((project) => ({ ...project, look: 'fucina' as const }))
  });
  session.selectProject('p2');
  await drawn();
  expect(session.project).toMatchObject({ id: 'p2', look: 'fucina' });
});

describe('the connected apps', () => {
  const claude = {
    id: 'g1',
    connection: '#1',
    client: 'Claude for Ada',
    returnsTo: ['claude.ai'],
    renewedAt: '2026-01-01T00:00:00Z'
  };
  /** Answers the list of apps with what `grants` gives, and the rest as signed in. */
  const listing = (grants: () => unknown) => (request: SentRequest) =>
    request.path === '/api/connector/grants' ? grants() : answers(request);

  test('show one that was connected in another tab', async () => {
    let grants: readonly unknown[] = [];
    answer = listing(() => ({ grants }));
    const view = await mountComponent(ConnectPage, {});
    expect(view.page.textContent).not.toContain('Claude for Ada');
    grants = [claude];
    await tell({ kind: 'members', projectId: 'p1' });
    expect(view.page.textContent).toContain('Claude for Ada');
    await view.close();
  });

  test('stay on screen when a refresh fails', async () => {
    let down = false;
    answer = listing(() =>
      down ? Response.json({ error: 'internal' }, { status: 500 }) : { grants: [claude] }
    );
    const view = await mountComponent(ConnectPage, {});
    down = true;
    await tell({ kind: 'members', projectId: 'p1' });
    expect(view.page.textContent).toContain('Claude for Ada');
    expect(toasts.items.map((toast) => toast.text)).toContain('internal');
    await view.close();
  });

  test('never offer to revoke again one that was just revoked', async () => {
    const waiting: ((answer: unknown) => void)[] = [];
    let revoked = false;
    answer = listing(() =>
      revoked ? new Promise((resolve) => waiting.push(resolve)) : { grants: [claude] }
    );
    const view = await mountComponent(ConnectPage, {});
    revoked = true;
    await view.click('Revoke');
    // The API tells of the change too, so a second load overtakes the page's own.
    await tell({ kind: 'members', projectId: 'p1' });
    waiting[0]?.({ grants: [] });
    await drawn();
    expect(view.page.querySelector<HTMLButtonElement>('.apps button')?.disabled).toBe(true);
    waiting[1]?.({ grants: [] });
    await drawn();
    expect(view.page.querySelector('.apps')).toBeNull();
    await view.close();
  });
});

test('an older answer about who is signed in never replaces a newer one', async () => {
  let land = () => {};
  const old = member('Ada', ['see']);
  answer = () => new Promise((resolve) => (land = () => resolve(old)));
  const outrun = session.load();
  await drawn();
  answer = () => member('Ada Byron', ['see']);
  await session.load();
  land();
  await outrun;
  expect(session.me?.member.name).toBe('Ada Byron');
});

test('an answer on its way when someone signs out does not sign them back in', async () => {
  let land = () => {};
  answer = ({ path }) =>
    path === '/api/me' ? new Promise((resolve) => (land = () => resolve(me))) : {};
  const outrun = session.load();
  await drawn();
  await session.signOut();
  land();
  await outrun;
  expect(session.me).toBeNull();
  expect(session.status).toBe('signed-out');
});

test('a change of what the member may see leaves the live stream open', async () => {
  const { connect, disconnect } = live;
  const { start } = shared;
  let cuts = 0;
  Object.assign(live, { connect: () => {}, disconnect: () => (cuts += 1) });
  // Loading the board reads the member's rights, as the real one does before it asks the API.
  shared.start = () => void session.technical;
  const children = createRawSnippet(() => ({ render: () => '<p></p>' }));
  const view = await mountComponent(Layout, { children });
  session.me = member('Ada', ['see']);
  await drawn();
  expect(cuts).toBe(0);
  await view.close();
  expect(cuts).toBe(1);
  Object.assign(live, { connect, disconnect });
  shared.start = start;
});
