/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { browser, drawn, mountComponent } from './components';
import { signedIn } from './fixtures';
import { serve } from './served';

const { default: CommentForm } = await import('../src/lib/components/CommentForm.svelte');
const { default: SidebarAccount } = await import('../src/lib/components/SidebarAccount.svelte');
const { default: MemberName } = await import('../src/lib/components/MemberName.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

let server: ReturnType<typeof serve>;
let answer: () => void;

beforeEach(() => {
  const answered = new Promise<void>((resolve) => (answer = resolve));
  server = serve(async () => {
    await answered;
    return {};
  });
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
});

/** Enter pressed twice, the second time before the API answered the first. */
const enterTwice = async (field: Element | null, keys: KeyboardEventInit = {}) => {
  for (const _ of [1, 2]) {
    field?.dispatchEvent(
      new browser.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...keys })
    );
    await drawn();
  }
};

const posted = () => server.requests.filter((request) => request.method === 'POST').length;

describe('Enter pressed again before the answer', () => {
  test('posts a comment once', async () => {
    const view = await mountComponent(CommentForm, {
      number: 1,
      comment: 'Looks fine',
      sending: false,
      onsent: async () => true
    });
    await enterTwice(view.page.querySelector('textarea'), { ctrlKey: true });
    expect(posted()).toBe(1);
    answer();
    await view.close();
  });

  test('saves a name once', async () => {
    const view = await mountComponent(MemberName, { id: 'm2', name: 'Bo', renamable: true });
    await view.click("Change Bo's name");
    await enterTwice(view.page.querySelector('input'));
    expect(posted()).toBe(1);
    answer();
    await view.close();
  });

  test('sends nothing for the Enter that only confirms a word being composed', async () => {
    const view = await mountComponent(MemberName, { id: 'm2', name: 'Bo', renamable: true });
    await view.click("Change Bo's name");
    await enterTwice(view.page.querySelector('input'), { isComposing: true });
    await enterTwice(view.page.querySelector('input'), { keyCode: 229 });
    expect(posted()).toBe(0);
    expect(view.page.querySelector('input')).not.toBeNull();
    await view.close();
  });

  test('sends nothing for a name left empty', async () => {
    const view = await mountComponent(MemberName, { id: 'm2', name: ' ', renamable: true });
    await view.click("Change  's name");
    await enterTwice(view.page.querySelector('input'));
    expect(posted()).toBe(0);
    await view.close();
  });
});

test('a member in no project is offered no name to change, which nothing could save', async () => {
  const offered = async () => {
    const view = await mountComponent(SidebarAccount, {
      theme: 'light' as const,
      oncycletheme: () => {},
      renaming: false
    });
    const pencils = view.page.querySelectorAll('[aria-label="Change your name"]').length;
    await view.close();
    return pencils;
  };
  expect(await offered()).toBe(1);
  session.projectId = null;
  expect(await offered()).toBe(0);
});
