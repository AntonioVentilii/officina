/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { mountComponent } from './components';
import type { Run } from '../src/lib/types';

const { default: RunRow } = await import('../src/lib/components/RunRow.svelte');

const run: Run = {
  id: 'r1',
  taskNumber: 1,
  taskTitle: 'Rename settings',
  role: 'builder',
  label: 'Builder',
  agentVersion: 1,
  stage: 'building',
  status: 'running',
  model: null,
  costCents: null,
  tokens: null,
  startedAt: '2026-01-01T00:00:00Z',
  finishedAt: null,
  eventCount: 1,
  consoleUrl: null,
  result: null
};

test('a run at work reads in ink, never in the yellow of what waits on you', async () => {
  const view = await mountComponent(RunRow, { run });
  const status = view.page.querySelector('.pill');
  expect(status?.textContent).toContain('Running');
  expect(status?.classList.contains('info')).toBe(true);
  expect(status?.classList.contains('accent')).toBe(false);
  await view.close();
});
