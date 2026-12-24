/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mountComponent } from './components';
import { proposedLearning, signedIn, taskDetail } from './fixtures';
import { serve } from './served';
import type { TaskDetail } from '../src/lib/types';

const { default: ActionPanel } = await import('../src/lib/components/ActionPanel.svelte');
const { default: LearningDecide } = await import('../src/lib/components/LearningDecide.svelte');
const { session } = await import('../src/lib/state/session.svelte.ts');

const asked = taskDetail({
  stage: 'speccing',
  blocked: {
    question: 'Which name?',
    askedOf: 'you',
    needs: [],
    options: [],
    version: 3,
    handTo: []
  },
  actions: ['answer', 'close_merged', 'cancel']
});
const checking = taskDetail({ stage: 'verifying', actions: ['approve', 'changes', 'cancel'] });

let server: ReturnType<typeof serve>;
const bodies = () => server.requests.map((request) => request.body).filter(Boolean);

beforeEach(() => {
  server = serve(() => ({ stage: 'speccing', rewriting: false }));
  session.me = signedIn();
  session.projectId = 'p1';
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
});

const panel = (shown: TaskDetail) =>
  mountComponent(ActionPanel, { task: shown, onchanged: async () => true, onwatch: () => {} });

describe('words written for one action', () => {
  test('an answer never shows as the reason to close or to cancel the task', async () => {
    const view = await panel(asked);
    await view.write(view.find('textarea', 'Your answer'), 'Call it Preferences');
    expect(view.find('textarea', 'Why is it done').value).toBe('');
    await view.click('Cancel this task');
    expect(view.find('textarea', 'Why is this cancelled').value).toBe('');
    expect(view.find('button', 'Cancel task').disabled).toBe(true);
    expect(view.find('textarea', 'Your answer').value).toBe('Call it Preferences');
    await view.close();
  });

  test('an answer left unsent is gone once another question is asked', async () => {
    const view = await panel(asked);
    await view.write(view.find('textarea', 'Your answer'), 'Call it Preferences');
    // A comment, or a check, loads the same question again.
    await view.update({ task: { ...asked } });
    expect(view.find('textarea', 'Your answer').value).toBe('Call it Preferences');
    const blocked = { ...asked.blocked!, question: 'Delete old data?', version: 7 };
    await view.update({ task: { ...asked, blocked } });
    expect(view.find('textarea', 'Your answer').value).toBe('');
    await view.close();
  });

  test('changes asked for never show as the reason to cancel, and each is sent as written', async () => {
    const view = await panel(checking);
    await view.click('Ask for changes');
    await view.write(view.find('textarea', 'What should change'), 'Shorter title');
    await view.click('Cancel this task');
    expect(view.find('textarea', 'Why is this cancelled').value).toBe('');
    await view.write(view.find('textarea', 'Why is this cancelled'), 'Not needed');
    await view.click('Cancel task');
    expect(bodies()).toEqual([{ type: 'cancel', reason: 'Not needed' }]);
    await view.close();
  });

  test('notes on the plan are gone once the plan is behind, and a reason to cancel stays', async () => {
    const plan = taskDetail({ stage: 'spec_review', actions: ['approve', 'changes', 'cancel'] });
    const view = await panel(plan);
    await view.click('Ask for changes');
    await view.write(view.find('textarea', 'What should change'), 'Shorter plan');
    await view.update({ task: checking });
    await view.click('Ask for changes');
    expect(view.find('textarea', 'What should change').value).toBe('');
    await view.click('Cancel this task');
    await view.write(view.find('textarea', 'Why is this cancelled'), 'Not needed');
    await view.update({ task: plan });
    expect(view.find('textarea', 'Why is this cancelled').value).toBe('Not needed');
    await view.close();
  });

  test('a yes over open items is asked for again when the task comes back to be checked', async () => {
    const open = {
      ...checking,
      checklist: {
        checklist: ['Open the page'],
        userVisible: true,
        headSha: 'abc',
        checks: [],
        outcomes: [],
        canCheck: false
      }
    };
    const view = await panel(open);
    await view.click('Looks good');
    expect(view.find('button', 'Approve anyway')).toBeDefined();
    await view.update({ task: taskDetail({ stage: 'building' }) });
    await view.update({ task: open });
    expect(view.find('button', 'Looks good')).toBeDefined();
    await view.close();
  });

  test('a note written to reject a learning is not sent when it is accepted instead', async () => {
    const view = await mountComponent(LearningDecide, {
      learning: proposedLearning(),
      work: null,
      opensPullRequest: false,
      sent: null
    });
    await view.click('Reject');
    await view.write(view.find('input', 'Why not?'), 'Too vague');
    await view.click('Back');
    await view.click('Accept');
    expect(bodies()).toEqual([{ decision: 'accept', rewrittenAt: null }]);
    await view.close();
  });
});
