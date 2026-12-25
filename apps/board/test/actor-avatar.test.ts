/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { mountComponent } from './components';
import { taskDetail } from './fixtures';
import type { Comment } from '../src/lib/types';

const { default: TaskOverview } = await import('../src/lib/components/TaskOverview.svelte');
const { default: Timeline } = await import('../src/lib/components/Timeline.svelte');

const comment = (extra: Partial<Comment>): Comment => ({
  id: 'c1',
  author: 'Ada',
  authorKind: 'member',
  authorRole: null,
  via: null,
  body: 'On which page?',
  at: '2026-01-01T00:00:00Z',
  ...extra
});
const byAgent = comment({
  id: 'c2',
  author: 'Interviewer',
  authorKind: 'agent',
  authorRole: 'interviewer'
});

test("an agent's comment carries the agent's mark, and a person's their letters", async () => {
  const view = await mountComponent(Timeline, { events: [], comments: [comment({}), byAgent] });
  const [person, agent] = view.page.querySelectorAll('.rail');
  expect(person?.textContent?.trim()).toBe('A');
  expect(agent?.querySelector('[role=img]')?.getAttribute('aria-label')).toBe('Interviewer');
  expect(agent?.textContent?.trim()).toBe('');
  await view.close();
});

test('a request Officina opened is not drawn as written by a person', async () => {
  const view = await mountComponent(TaskOverview, {
    task: taskDetail({ request: comment({ author: 'Officina', authorKind: 'engine' }) }),
    onchecked: () => {}
  });
  const who = view.page.querySelector('.request .who');
  expect(who?.querySelector('.engine')).not.toBeNull();
  expect(who?.querySelector('.avatar')).toBeNull();
  await view.close();
});
