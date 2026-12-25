/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { proposedLearning, signedIn, taskDetail } from './fixtures';
import { serve, type SentRequest } from './served';
import { BOARD_HEADING_ID } from '../src/lib/drawer';
import type { ConnectedApp } from '../src/lib/types';

const { default: CommentForm } = await import('../src/lib/components/CommentForm.svelte');
const { default: Guide } = await import('../src/lib/components/Guide.svelte');
const { default: LearningDecide } = await import('../src/lib/components/LearningDecide.svelte');
const { default: NewRequest } = await import('../src/lib/components/NewRequest.svelte');
const { default: Sidebar } = await import('../src/lib/components/Sidebar.svelte');
const { default: SidebarAccount } = await import('../src/lib/components/SidebarAccount.svelte');
const { default: TaskDrawer } = await import('../src/lib/components/TaskDrawer.svelte');
const { default: TaskOverview } = await import('../src/lib/components/TaskOverview.svelte');
const { default: Connect } = await import('../src/routes/connect/+page.svelte');
const { default: Inbox } = await import('../src/routes/inbox/+page.svelte');
const { default: Learnings } = await import('../src/routes/learnings/+page.svelte');
const { default: BoardPage } = await import('../src/routes/+page.svelte');
const { default: SignIn } = await import('../src/routes/signin/+page.svelte');
const { board } = await import('../src/lib/state/board.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');

type View = Awaited<ReturnType<typeof mountComponent>>;

let task = taskDetail();
let answer: (request: SentRequest) => unknown;
let server: ReturnType<typeof serve>;

beforeEach(() => {
  answer = () => task;
  server = serve((request) => answer(request));
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
});

const app = (id: string, returnsTo: string): ConnectedApp => ({
  id,
  connection: `#${id}`,
  client: 'An app',
  returnsTo: [returnsTo],
  renewedAt: '2026-01-01T00:00:00Z'
});

/** Presses a button as a keyboard does, with the focus on it. */
const press = async (view: View, words: string) => {
  view.find('button', words).focus();
  await view.click(words);
};

const focused = () => {
  const { activeElement } = document;
  return (
    activeElement?.getAttribute('placeholder') ??
    activeElement?.getAttribute('aria-label') ??
    activeElement?.textContent?.trim()
  );
};

describe('the focus', () => {
  test('goes to the form a button of the task opens, and back to the buttons', async () => {
    task = taskDetail({ stage: 'verifying', actions: ['changes', 'approve', 'cancel'] });
    const view = await mountComponent(TaskDrawer, { number: 1 });
    await press(view, 'Ask for changes');
    expect(focused()).toStartWith('What should change?');
    await press(view, 'Back');
    expect(focused()).toBe('Ask for changes');
    await press(view, 'Cancel this task');
    expect(focused()).toBe('Why is this cancelled?');
    await press(view, 'Keep it');
    expect(focused()).toBe('Cancel this task');
    await view.close();
  });

  test('goes to the title of a hand-in, the first thing to write', async () => {
    task = taskDetail({ stage: 'building', actions: ['hand_in'] });
    const view = await mountComponent(TaskDrawer, { number: 1 });
    await press(view, 'Hand in the build');
    expect(focused()).toStartWith('feat(scope)');
    await press(view, 'Back');
    expect(focused()).toBe('Hand in the build');
    await view.close();
  });

  test('starts at the title of a new request, not at the button that closes it', async () => {
    const view = await mountComponent(NewRequest, { onclose: () => {} });
    expect(document.activeElement).toBe(view.page.querySelector('input'));
    await view.close();
  });

  test('goes to the note of a rejection, and back to Reject', async () => {
    const view = await mountComponent(LearningDecide, {
      learning: proposedLearning(),
      work: null,
      opensPullRequest: false,
      sent: null
    });
    await press(view, 'Reject');
    expect(focused()).toStartWith('Why not?');
    await press(view, 'Back');
    expect(focused()).toBe('Reject');
    await view.close();
  });

  test('goes back to the item whose check was left', async () => {
    task = taskDetail({
      stage: 'verifying',
      checklist: {
        checklist: ['Open the page', 'Read the title'],
        userVisible: true,
        headSha: 'abc',
        checks: [],
        outcomes: [{ value: 'ok', label: 'OK' }],
        canCheck: true
      }
    });
    const view = await mountComponent(TaskDrawer, { number: 1 });
    const second = view.page.querySelectorAll<HTMLLIElement>('.checklist li')[1];
    second?.querySelector('button')?.click();
    await drawn();
    await press(view, 'Back');
    expect(document.activeElement?.closest('li')).toBe(second ?? null);
    await view.close();
  });

  test('goes back to the pencil once the name is left as it was', async () => {
    const view = await mountComponent(SidebarAccount, {
      theme: 'dark' as const,
      oncycletheme: () => {},
      renaming: false
    });
    await press(view, "Change Ada's name");
    expect(focused()).toBe('Name and surname');
    await press(view, 'Cancel');
    expect(focused()).toBe("Change Ada's name");
    await view.close();
  });

  test('stays where the person put it when the task changes elsewhere', async () => {
    task = taskDetail({ stage: 'verifying', actions: ['changes', 'approve', 'cancel'] });
    const view = await mountComponent(TaskDrawer, { number: 1 });
    await press(view, 'Ask for changes');
    view.find('button', 'Plan').focus();
    await view.click('Back');
    expect(focused()).toBe('Plan');
    await view.close();
  });

  /** Presses a row's button, which is off until the answer lands. */
  const pressAndLand = async (view: View, words: string) => {
    let land = () => {};
    answer = () => new Promise((resolve) => (land = () => resolve({})));
    const button = view.find('button', words);
    await press(view, words);
    expect(button.disabled).toBe(true);
    // Chrome takes the focus from a button as it is switched off; jsdom leaves it there.
    button.disabled = false;
    button.blur();
    button.disabled = true;
    await drawn();
    expect(document.activeElement).toBe(document.body);
    answer = () => ({ grants: [app('g2', 'cursor.com')] });
    land();
    await drawn();
  };

  test('goes to the next notice once one is marked as read', async () => {
    const at = '2026-01-01T00:00:00Z';
    board.notices = ['First', 'Second'].map((text) => ({
      id: text,
      kind: 'invite_accepted',
      text,
      createdAt: at
    }));
    const view = await mountComponent(Inbox, {});
    await pressAndLand(view, 'Mark as read');
    expect(document.activeElement?.closest('li')?.textContent).toContain('Second');
    board.notices = [];
    await view.close();
  });

  /** Accepts the first of two learnings with the focus on its button, then checks where it is. */
  const decideFirstOf = async (view: View, list: string) => {
    // By its place: the tabs above are named after the same decisions.
    const accept = view.page.querySelector<HTMLButtonElement>(`${list} .btn.primary`);
    accept?.focus();
    accept?.click();
    await drawn();
    board.learnings = board.learnings.slice(1);
    await drawn();
    expect(view.page.textContent).not.toContain('First');
    expect(document.activeElement?.closest(list)?.textContent).toContain('Second');
    board.learnings = [];
    await view.close();
  };

  const twoLearnings = () =>
    ['First', 'Second'].map((title) =>
      proposedLearning({ id: title, title, taskNumber: task.number })
    );

  test('goes to the next learning once one is decided', async () => {
    board.learnings = twoLearnings();
    await decideFirstOf(await mountComponent(Learnings, {}), '.list');
  });

  test('waits for the list once a learning is rejected', async () => {
    const { refresh } = board;
    let land = () => {};
    board.refresh = () => new Promise((resolve) => (land = () => resolve(true)));
    board.learnings = twoLearnings();
    const view = await mountComponent(Learnings, {});
    const reject = () =>
      [...view.page.querySelectorAll<HTMLButtonElement>('.list .btn')].find((button) =>
        button.textContent?.includes('Reject')
      );
    reject()?.click();
    await drawn();
    const pressed = reject();
    pressed?.focus();
    pressed?.click();
    await drawn();
    await drawn();
    expect(pressed?.isConnected).toBe(true);
    board.learnings = board.learnings.slice(1);
    land();
    await drawn();
    expect(document.activeElement?.closest('.list')?.textContent).toContain('Second');
    board.refresh = refresh;
    board.learnings = [];
    await view.close();
  });

  test("goes to the next learning in a task's drawer too", async () => {
    board.learnings = twoLearnings();
    const view = await mountComponent(TaskOverview, { task, onchecked: () => {} });
    await decideFirstOf(view, '.learned');
  });

  test('stays by a learning being decided, and goes on once it leaves the list', async () => {
    board.learnings = ['First', 'Second', 'Third'].map((title) =>
      proposedLearning({ id: title, title, taskNumber: 1 })
    );
    answer = () => new Promise(() => {});
    const view = await mountComponent(Learnings, {});
    const accept = view.page.querySelectorAll<HTMLButtonElement>('.list .btn.primary')[1];
    accept?.focus();
    accept?.click();
    await drawn();
    const row = () =>
      [...view.page.querySelectorAll('.list > *')].find((each) =>
        each.contains(document.activeElement)
      )?.textContent;
    expect(row()).toContain('Second');
    board.learnings = board.learnings.filter(({ title }) => title !== 'Second');
    await drawn();
    expect(row()).toContain('Third');
    board.learnings = [];
    await view.close();
  });

  test('goes to the next app once one is revoked', async () => {
    answer = () => ({ grants: [app('g1', 'claude.ai'), app('g2', 'cursor.com')] });
    const view = await mountComponent(Connect, {});
    await pressAndLand(view, 'Revoke');
    expect(document.activeElement?.closest('li')?.textContent).toContain('cursor.com');
    await view.close();
  });

  test('is given back by the dialog itself, which its Cancel closes', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const view = await mountComponent(NewRequest, { onclose: () => {} });
    expect(view.page.querySelector('dialog')?.open).toBe(true);
    await press(view, 'Cancel');
    expect(view.page.querySelector('dialog')?.open).toBe(false);
    expect(document.activeElement).toBe(opener);
    await view.close();
    opener.remove();
  });

  test('is back on what opened the guide when one of its examples opens the request form', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const seen: string[] = [];
    const view = await mountComponent(Guide, {
      onclose: () => seen.push('closed'),
      onexample: () => {
        expect(document.activeElement).toBe(opener);
        seen.push('example');
      }
    });
    await press(view, 'Report a bug');
    expect(seen).toEqual(['closed', 'example']);
    await view.close();
    opener.remove();
  });
});

test('goes back to the board from a task, however the task was left', async () => {
  const { leftTask } = await import('./app.svelte.ts');
  const view = await mountComponent(BoardPage, {});
  expect(document.activeElement).toBe(document.body);
  leftTask(7);
  expect(document.activeElement?.id).toBe(BOARD_HEADING_ID);
  const card = view.page.appendChild(document.createElement('a'));
  card.href = '/tasks/7';
  leftTask(7, 'a project the member is not in');
  expect(document.activeElement?.id).toBe(BOARD_HEADING_ID);
  leftTask(7, 'p1');
  expect(document.activeElement).toBe(card);
  card.blur();
  leftTask(7);
  expect(document.activeElement).toBe(card);
  await view.close();
});

describe('a button hidden while its action is at work', () => {
  const triaged = taskDetail({ actions: ['accept', 'cancel'] });

  /** Presses Accept, whose button hides until the answer comes. */
  const accepting = async () => {
    let reply = (_: unknown) => {};
    task = triaged;
    answer = ({ body }) => (body ? new Promise((resolve) => (reply = resolve)) : task);
    const hides = document.head.appendChild(document.createElement('style'));
    const view = await mountComponent(TaskDrawer, { number: 1 });
    await press(view, 'Accept');
    // A browser takes the focus from what it hides; jsdom does not, nor lets it be taken after.
    view.find('button', 'Accept').blur();
    hides.textContent = '.away { display: none }';
    await drawn();
    return {
      reply: async (response: unknown) => {
        reply(response);
        await drawn();
        await drawn();
      },
      close: async () => {
        await view.close();
        hides.remove();
      }
    };
  };

  test('has the focus again when the action is refused', async () => {
    const { reply, close } = await accepting();
    await reply(Response.json({ error: 'try again' }, { status: 409 }));
    expect(focused()).toBe('Accept');
    await close();
  });

  test('has the focus again when the decision on a learning is refused', async () => {
    const { refresh } = board;
    board.refresh = async () => true;
    board.learnings = [proposedLearning()];
    let reply = (_: unknown) => {};
    answer = () => new Promise((resolve) => (reply = resolve));
    const hides = document.head.appendChild(document.createElement('style'));
    const view = await mountComponent(Learnings, {});
    const reject = () =>
      [...view.page.querySelectorAll<HTMLButtonElement>('.list .btn')].find((button) =>
        button.textContent?.includes('Reject')
      );
    reject()?.click();
    await drawn();
    const pressed = reject();
    pressed?.focus();
    pressed?.click();
    pressed?.blur();
    hides.textContent = '.away { display: none }';
    await drawn();
    expect(document.activeElement).toBe(document.body);
    reply(Response.json({ error: 'try again' }, { status: 503 }));
    await drawn();
    await drawn();
    expect(pressed?.isConnected).toBe(true);
    expect(document.activeElement).toBe(pressed ?? null);
    board.refresh = refresh;
    board.learnings = [];
    await view.close();
    hides.remove();
  });

  test('leaves it to what takes its place when the task moves on', async () => {
    const { reply, close } = await accepting();
    task = taskDetail({
      stage: 'speccing',
      waitingOn: { kind: 'agent', label: 'The spec agent writes the plan', me: false },
      actions: ['cancel']
    });
    await reply({ stage: 'speccing' });
    expect(focused()).toBe('Cancel this task');
    await close();
  });
});

test('goes to Connect GitHub once the account is disconnected', async () => {
  const connected = signedIn({ githubAvailable: true, github: { login: 'ada' } });
  session.me = connected;
  answer = ({ path }) => (path === '/api/me' ? { ...connected, github: null } : {});
  const view = await mountComponent(Sidebar, { theme: 'light' as const, oncycletheme: () => {} });
  await press(view, 'Disconnect');
  await drawn();
  await drawn();
  expect(focused()).toBe('Connect GitHub');
  await view.close();
});

describe('the nearest row has the focus once one in the middle of a list is dealt with', () => {
  const three = ['First', 'Second', 'Third'];

  /** Presses the second button of the list, and says where the focus is once `goes` took its row. */
  const afterTheSecond = async (view: View, words: string, goes: () => void) => {
    const buttons = [...view.page.querySelectorAll('button')].filter((button) =>
      [button.textContent?.trim(), button.getAttribute('aria-label')].includes(words)
    );
    buttons[1]?.focus();
    buttons[1]?.click();
    goes();
    await drawn();
    await drawn();
    const row = document.activeElement?.closest('li')?.textContent;
    await view.close();
    return row;
  };

  test('in the Inbox', async () => {
    board.notices = three.map((text) => ({
      id: text,
      kind: 'invite_accepted',
      text,
      createdAt: '2026-01-01T00:00:00Z'
    }));
    const goes = () => (board.notices = board.notices.filter(({ text }) => text !== 'Second'));
    const row = await afterTheSecond(await mountComponent(Inbox, {}), 'Mark as read', goes);
    expect(row).toContain('Third');
    board.notices = [];
  });

  test('on the connected apps page', async () => {
    let grants = three.map((name) => app(name, name));
    answer = () => ({ grants });
    const view = await mountComponent(Connect, {});
    const goes = () => (grants = grants.filter(({ id }) => id !== 'Second'));
    expect(await afterTheSecond(view, 'Revoke', goes)).toContain('Third');
  });
});

describe('a button that goes off while its request is sent', () => {
  /** Holds the answer to what a button sends, and takes the focus from it as a browser does. */
  const refusing = async (view: View, words: string) => {
    let refuse = () => {};
    answer = () =>
      new Promise((resolve) => {
        refuse = () => resolve(Response.json({ error: 'try again' }, { status: 503 }));
      });
    const button = view.find('button', words);
    button.focus();
    button.click();
    // Before it is drawn switched off: after that jsdom no longer lets the focus be taken.
    button.blur();
    await drawn();
    expect(document.activeElement).toBe(document.body);
    refuse();
    await drawn();
    await drawn();
  };

  test('has the focus again when a comment is refused', async () => {
    const view = await mountComponent(CommentForm, {
      number: 1,
      comment: 'Also on the phone.',
      sending: false,
      onsent: async () => true
    });
    await refusing(view, 'Comment');
    expect(focused()).toBe('Comment');
    await view.close();
  });

  test('has the focus again when a request is refused', async () => {
    const draft = { title: 'A clearer title', request: 'Say what the page is for.' };
    const view = await mountComponent(NewRequest, { onclose: () => {}, draft });
    await refusing(view, 'Open request');
    expect(focused()).toBe('Open request');
    await view.close();
  });

  test('leaves the focus to what takes its place when a sign-in link is refused', async () => {
    browser.history.replaceState(null, '', '/signin#token');
    answer = ({ path }) => {
      if (path === '/auth/options') return { github: true };
      return path === '/auth/redeem'
        ? Response.json({ error: 'conflict' }, { status: 409 })
        : signedIn();
    };
    const view = await mountComponent(SignIn, {});
    await drawn();
    await refusing(view, 'Use this link');
    expect(document.activeElement).not.toBe(document.body);
    await view.close();
    browser.history.replaceState(null, '', '/');
  });
});
