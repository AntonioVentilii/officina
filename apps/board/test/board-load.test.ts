/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { drawn } from './components';
import { card, signedIn } from './fixtures';
import { serve, type SentRequest } from './served';
import type { Permission } from '../src/lib/types';

const { board: shared } = await import('../src/lib/state/board.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');

/** What each list of a project answers, its board holding one task. */
const holding =
  (number: number) =>
  ({ path }: SentRequest): unknown => {
    if (path.endsWith('/board')) return { tasks: [card(number, 'triage')], roleLabels: {} };
    if (path.endsWith('/runs')) return { runs: [], agents: [], costCents: 40 };
    if (path.endsWith('/learnings')) return { learnings: [] };
    if (path.endsWith('/members')) return { members: [] };
    return { notifications: [] };
  };

/** The board under test: one of its own, since the page's keeps the project it once started. */
let board: typeof shared;

const shown = () => board.tasks.map(({ number }) => number);

let answer: (request: SentRequest) => unknown;
let server: ReturnType<typeof serve>;

const signInWith = (can: readonly Permission[]) => {
  const [project] = signedIn().projects;
  session.me = signedIn({
    projects: project ? ['p1', 'p2'].map((id) => ({ ...project, id, can })) : []
  });
  session.projectId = 'p1';
};

beforeEach(async () => {
  answer = holding(1);
  server = serve((request) => answer(request));
  signInWith(['see', 'see_runs']);
  board = Reflect.construct(shared.constructor, []);
  board.start('p1');
  await drawn();
  server.requests.length = 0;
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
});

describe("the board's load", () => {
  test('changes nothing once a newer one has started, however late it answers', async () => {
    const late: (() => void)[] = [];
    answer = (request) => new Promise((resolve) => late.push(() => resolve(holding(2)(request))));
    const outrun = board.refresh();
    answer = holding(3);
    expect(await board.refresh()).toBe(true);
    for (const land of late) land();
    expect(await outrun).toBe(false);
    expect(shown()).toEqual([3]);
  });

  test('asks for runs, learnings and members only for who may see them', async () => {
    const asked = () => server.requests.map(({ path }) => path.split('/').at(-1));
    await board.refresh();
    expect(asked()).toEqual(['board', 'runs', 'learnings', 'members', 'notifications']);
    server.requests.length = 0;
    signInWith(['see']);
    expect(await board.refresh()).toBe(true);
    expect(asked()).toEqual(['board', 'notifications']);
  });

  test('that fails says why and keeps the cards, until one that lands', async () => {
    answer = () => Response.json({ error: 'the database is away' }, { status: 503 });
    expect(await board.refresh()).toBe(false);
    expect(board.error).toBe('the database is away');
    expect(shown()).toEqual([1]);
    answer = holding(2);
    await board.refresh();
    expect(board.error).toBeNull();
    expect(shown()).toEqual([2]);
  });

  test('starts over for another project, and only then', async () => {
    board.start('p1');
    expect(server.requests).toEqual([]);
    expect(shown()).toEqual([1]);
    answer = holding(2);
    board.start('p2');
    expect(shown()).toEqual([]);
    expect(board.loaded).toBe(false);
    await drawn();
    expect(shown()).toEqual([2]);
  });
});
