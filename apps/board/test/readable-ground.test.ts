/// <reference types="bun" />
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mountComponent } from './components';
import { contrast } from './contrast';
import { signedIn, taskDetail } from './fixtures';
import { coloursIn, stylesOf } from './styles';

const { default: ActionPanel } = await import('../src/lib/components/ActionPanel.svelte');
const { default: Sidebar } = await import('../src/lib/components/Sidebar.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

const LOOKS = ['fucina', 'modernista', 'tecnica'];
const THEMES = ['light', 'dark'];

const css = (...paths: string[]) => ['app.css', 'fucina.css', ...paths].map(stylesOf).join('');

beforeEach(() => {
  const me = signedIn();
  const [project] = me.projects;
  session.me = { ...me, projects: [project!, { ...project!, id: 'p2', repo: 'octo/farm' }] };
  session.projectId = 'p1';
});

afterEach(() => {
  session.me = null;
  session.projectId = null;
});

test("the sidebar's project picker and name editor are drawn in the sidebar's own ink", async () => {
  const view = await mountComponent(Sidebar, { theme: 'system' as const, oncycletheme: () => {} });
  await view.click("Change Ada's name");
  const html = view.page.innerHTML;
  await view.close();

  for (const look of LOOKS)
    for (const theme of THEMES) {
      const colour = coloursIn(html, css('lib/components/Sidebar.svelte'), look, theme);
      for (const selector of ['.project', '.rename .field', '.rename .btn']) {
        const own = colour(selector, 'background-color');
        const ground = own.startsWith('#') ? own : colour(selector, '--nav-bg');
        // A field takes the ink of what stands around it, a button the text's.
        const ink = colour(selector, selector.endsWith('.btn') ? '--text' : '--nav-text');
        expect(contrast(ink, ground), `${selector} in ${look}, ${theme}`).toBeGreaterThan(4.5);
      }
    }
});

test('a quotation in a question for you can be read in every look and theme', async () => {
  const view = await mountComponent(ActionPanel, {
    task: taskDetail({
      blocked: {
        question: 'You wrote:\n\n> Rename it.\n\nTo what?',
        options: [],
        version: 1,
        askedOf: 'you',
        needs: [],
        handTo: []
      },
      waitingOn: { kind: 'people', label: 'A question for you', me: true },
      actions: ['answer']
    }),
    onchanged: async () => true,
    onwatch: () => {}
  });
  const html = view.page.innerHTML;
  await view.close();

  const styles = css('lib/components/Markdown.svelte', 'lib/components/action-panel.css');
  for (const look of LOOKS)
    for (const theme of THEMES) {
      const colour = coloursIn(html, styles, look, theme);
      // Only Tecnica's block is not yellow.
      const ground = colour('.mine', look === 'tecnica' ? '--panel' : '--accent');
      expect(contrast(colour('blockquote', 'color'), ground), `${look}, ${theme}`).toBeGreaterThan(
        4.5
      );
    }
});
