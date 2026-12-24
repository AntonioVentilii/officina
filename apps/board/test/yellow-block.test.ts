/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mountComponent } from './components';
import { contrast } from './contrast';
import { signedIn, taskDetail } from './fixtures';
import { coloursIn, stylesOf } from './styles';

const { default: ActionPanel } = await import('../src/lib/components/ActionPanel.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

const STYLES = [
  'app.css',
  'lib/components/ActionGate.svelte',
  'lib/components/HandIn.svelte',
  'lib/components/action-panel.css'
].map(stylesOf);

/** What is drawn on, in each look: only Tecnica's block is not yellow. */
const GROUNDS = { fucina: '--accent', modernista: '--accent', tecnica: '--panel' };

beforeEach(() => {
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  session.me = null;
  session.projectId = null;
});

/** The block that waits on you, with the warning over open items and the hand-in form both open. */
const waitingOnYou = async () => {
  const task = taskDetail({
    stage: 'verifying',
    actions: ['approve', 'hand_in'],
    checklist: {
      checklist: ['Open the page'],
      userVisible: true,
      headSha: 'abc',
      checks: [],
      outcomes: [],
      canCheck: false
    }
  });
  const view = await mountComponent(ActionPanel, {
    task,
    onchanged: async () => true,
    onwatch: () => {}
  });
  await view.click('Looks good');
  await view.click('Hand in the build');
  const html = view.page.innerHTML;
  await view.close();
  return html;
};

test('what the block that waits on you says can be read in every look and theme', async () => {
  const html = await waitingOnYou();
  for (const [look, ground] of Object.entries(GROUNDS))
    for (const theme of ['light', 'dark']) {
      const colour = coloursIn(html, STYLES.join(''), look, theme);
      for (const text of ['.mine .confirm', '.mine .hand-in p'])
        expect(
          contrast(colour(text, 'color'), colour('.mine', ground)),
          `${text} in ${look}, ${theme}`
          // The least WCAG asks of text (1.4.3).
        ).toBeGreaterThanOrEqual(4.5);
    }
});
