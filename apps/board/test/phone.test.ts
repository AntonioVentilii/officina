/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import { stylesOf } from './styles';

const { default: BoardToolbar } = await import('../src/lib/components/BoardToolbar.svelte');
const { default: TaskHeader } = await import('../src/lib/components/TaskHeader.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

beforeEach(() => {
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  session.me = null;
  session.projectId = null;
});

/** What a drawn component's style comes to on a phone, in one look, over the board's own styles. */
const onPhone = (html: string, component: string, look: string) => {
  // jsdom has no width to match, so the phone's rules are made to apply.
  const css = ['app.css', `lib/components/${component}.svelte`]
    .map(stylesOf)
    .join('\n')
    .replaceAll('@media (max-width: 720px)', '@media all');
  const { window } = new JSDOM(`<html data-look="${look}"><style>${css}</style>${html}</html>`);
  return (selector: string) => {
    const element = window.document.querySelector(selector);
    if (!element) throw new Error(`nothing is drawn as ${selector}`);
    return window.getComputedStyle(element);
  };
};

const LOOKS = ['fucina', 'modernista', 'tecnica'];

test("a task's header lines up with what is under it on a phone, in every look", async () => {
  const view = await mountComponent(TaskHeader, { task: taskDetail(), onclose: () => {} });
  for (const look of LOOKS) {
    const { paddingLeft, paddingRight } = onPhone(
      view.page.innerHTML,
      'TaskHeader',
      look
    )('header');
    expect([look, paddingLeft, paddingRight]).toEqual([look, '16px', '16px']);
  }
  await view.close();
});

test("the board's filters reach the edges of a phone and no further, in every look", async () => {
  const filter = { query: '', onlyMine: false, lanes: [], showClosed: false };
  const view = await mountComponent(BoardToolbar, { filter, onrequest: () => {} });
  for (const look of LOOKS) {
    const styles = onPhone(view.page.innerHTML, 'BoardToolbar', look);
    const { paddingLeft, paddingRight } = styles('.toolbar');
    const { marginLeft, marginRight } = styles('.filters');
    expect([look, marginLeft, marginRight]).toEqual([look, `-${paddingLeft}`, `-${paddingRight}`]);
  }
  await view.close();
});

test("the board's title is no larger on a phone than the look makes it", async () => {
  const filter = { query: '', onlyMine: false, lanes: [], showClosed: false };
  const view = await mountComponent(BoardToolbar, { filter, onrequest: () => {} });
  const sizes = LOOKS.map(
    (look) => onPhone(view.page.innerHTML, 'BoardToolbar', look)('.page-title').fontSize
  );
  expect(sizes).toEqual(['48px', '56px', '28px']);
  await view.close();
});

test('nothing in a task header pushes away the button that closes it on a phone', async () => {
  const view = await mountComponent(TaskHeader, { task: taskDetail(), onclose: () => {} });
  for (const look of LOOKS) {
    const styles = onPhone(view.page.innerHTML, 'TaskHeader', look);
    const { flexWrap, position: bar } = styles('.bar');
    const { position, right } = styles('[aria-label="Close"]');
    expect([look, flexWrap, bar, position, right]).toEqual([
      look,
      'wrap',
      'relative',
      'absolute',
      '0px'
    ]);
  }
  await view.close();
});
