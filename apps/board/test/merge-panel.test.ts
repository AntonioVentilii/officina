/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mountComponent } from './components';
import { signedIn, taskDetail } from './fixtures';
import type { TaskDetail, TaskEvent } from '../src/lib/types';

const { default: ActionMerge } = await import('../src/lib/components/ActionMerge.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

type Recorded = readonly [type: string, payload?: Record<string, unknown>];

const verifiedBy = (memberId: string): Recorded => [
  'approval_recorded',
  { gate: 'verifying', satisfied: true, memberId }
];
const MERGING: Recorded = ['stage_changed', { from: 'verifying', to: 'merging' }];
const SENT_BACK: Recorded = ['stage_changed', { from: 'merging', to: 'building' }];

/** What the panel says of a merging task with this history, oldest first. */
const saysAfter = async (history: readonly Recorded[], extra: Partial<TaskDetail> = {}) => {
  const events = history.map(([type, payload = {}], index): TaskEvent => ({
    id: String(index + 1),
    type,
    actor: 'Officina',
    actorKind: 'engine',
    actorRole: null,
    via: null,
    payload,
    at: '2026-01-01T00:00:00Z'
  }));
  const task = taskDetail({ stage: 'merging', events, ...extra });
  const view = await mountComponent(ActionMerge, { task, busy: false });
  const words = view.page.textContent?.replace(/\s+/g, ' ').trim();
  await view.close();
  return words;
};

beforeEach(() => {
  session.me = signedIn({ github: { login: 'ada-gh' }, githubAvailable: true });
});

afterEach(() => {
  session.me = null;
});

describe('whose approval the merge panel waits for', () => {
  test('the viewer who passed the check reads that it is approved as them', async () => {
    expect(await saysAfter([verifiedBy('m1'), MERGING])).toContain(
      'Approving on GitHub as @ada-gh'
    );
  });

  test('a viewer with GitHub who did not pass the check is told to merge there', async () => {
    const says = await saysAfter([verifiedBy('m1'), verifiedBy('m2'), MERGING]);
    expect(says).toBe('Checked Merge the pull request on GitHub; the task closes itself.');
  });

  test('once the merge is left to a person, nobody waits for an approval', async () => {
    const says = await saysAfter([verifiedBy('m1'), MERGING, ['awaiting_merge']]);
    expect(says).toBe('Checked Merge the pull request on GitHub; the task closes itself.');
  });

  test('a viewer without GitHub is offered to connect it', async () => {
    session.me = signedIn({ githubAvailable: true });
    expect(await saysAfter([verifiedBy('m1'), MERGING])).toContain('Connect GitHub');
  });
});

test('a pull request GitHub merged at once is not told as waiting for its checks', async () => {
  const merged: Recorded = ['github_auto_merge', { merge: 'merged' }];
  const approved: Recorded = ['github_approved', { login: 'alice' }];
  const autoMerged = { autoMergeOn: true };
  expect(await saysAfter([MERGING, approved, merged], autoMerged)).toContain('Merged on GitHub');
  expect(await saysAfter([MERGING, merged], { ...autoMerged, autoVerified: true })).toContain(
    'Merged on GitHub'
  );
  const waiting: Recorded = ['github_auto_merge', { merge: 'auto_merge' }];
  expect(await saysAfter([MERGING, approved, waiting], autoMerged)).toContain('Auto-merge is on');
});

describe('a task that comes round to merging again', () => {
  test('a failed approval shows, not the one of the round before', async () => {
    const says = await saysAfter([
      MERGING,
      ['github_approved', { login: 'alice' }],
      SENT_BACK,
      MERGING,
      ['github_approval_failed', { login: 'bob', error: 'no access' }]
    ]);
    expect(says).toContain('Approving on GitHub as @bob failed');
    expect(says).toContain('no access');
    expect(says).not.toContain('@alice');
  });

  test('commits held in the round before are verified now', async () => {
    const again = [MERGING, ['merge_held'], SENT_BACK, MERGING] as const;
    expect(await saysAfter(again, { autoMergeOn: true })).toContain('Auto-merge is on');
    expect(await saysAfter([...again, ['merge_held']])).toContain('Do not merge yet');
    // The stray commit gone, GitHub merges it after all.
    const handedOver = [...again, ['merge_held'], ['github_auto_merge']] as const;
    expect(await saysAfter(handedOver, { autoMergeOn: true })).toContain('Auto-merge is on');
  });

  test('a head carried from an update is approved anew', async () => {
    const approved: Recorded = ['github_approved', { login: 'alice' }];
    const carried = [verifiedBy('m2'), MERGING, approved, ['head_carried']] as const;
    expect(await saysAfter(carried)).not.toContain('Approved on GitHub');
    expect(await saysAfter([...carried, approved])).toContain('Approved on GitHub as @alice');
  });
});
