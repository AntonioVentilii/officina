/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { drawn, mountComponent } from './components';
import { signedIn } from './fixtures';
import { serve } from './served';

const { default: CommentForm } = await import('../src/lib/components/CommentForm.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

let server: ReturnType<typeof serve>;
let recorded: () => void;

beforeEach(() => {
  server = serve(() => new Promise((resolve) => (recorded = () => resolve({}))));
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
});

const sending = async () => {
  const view = await mountComponent(CommentForm, {
    number: 1,
    comment: 'It works',
    sending: false,
    onsent: async () => true
  });
  await view.click('Comment');
  return view;
};

test('a comment that was sent leaves the box empty', async () => {
  const view = await sending();
  recorded();
  await drawn();
  expect(server.requests.map(({ body }) => body)).toEqual([{ body: 'It works' }]);
  expect(view.find('textarea', 'Add a comment').value).toBe('');
  await view.close();
});

test('what is written while a comment is being sent stays in the box', async () => {
  const view = await sending();
  await view.write(view.find('textarea', 'Add a comment'), 'It works, on a phone too');
  recorded();
  await drawn();
  expect(view.find('textarea', 'Add a comment').value).toBe('It works, on a phone too');
  await view.close();
});
