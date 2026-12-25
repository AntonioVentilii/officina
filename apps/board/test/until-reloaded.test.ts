/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { drawn, mountComponent } from './components';
import { proposedLearning, signedIn, taskDetail } from './fixtures';
import { serve } from './served';

const { default: ActionPanel } = await import('../src/lib/components/ActionPanel.svelte');
const { default: Checklist } = await import('../src/lib/components/Checklist.svelte');
const { default: LearningCard } = await import('../src/lib/components/LearningCard.svelte');
const { default: ModelForce } = await import('../src/lib/components/ModelForce.svelte');
const { default: TaskDrawer } = await import('../src/lib/components/TaskDrawer.svelte');
const { default: LearningsPage } = await import('../src/routes/learnings/+page.svelte');
const { board } = await import('../src/lib/state/board.svelte.ts');
const { session } = await import('../src/lib/state/session.svelte.ts');

const request = taskDetail({
  stage: 'request',
  waitingOn: { kind: 'agent', label: 'The interviewer reads it', me: false },
  actions: ['submit']
});
const triaged = taskDetail({ actions: ['accept', 'decline'] });

const { refresh } = board;
let server: ReturnType<typeof serve>;
/** Ends the reload under way: true when it landed, false when it failed or a newer one outran it. */
let end: (landed: boolean) => void;
const reload = () => new Promise<boolean>((resolve) => (end = resolve));

beforeEach(() => {
  server = serve(() => ({ stage: 'triage', rewriting: false }));
  session.me = signedIn();
  session.projectId = 'p1';
  board.refresh = reload;
});

afterEach(() => {
  server.restore();
  session.me = null;
  session.projectId = null;
  board.refresh = refresh;
});

const submitted = async () => {
  const view = await mountComponent(ActionPanel, {
    task: request,
    onchanged: reload,
    onwatch: () => {}
  });
  await view.click('Submit as is');
  return view;
};

const accepted = async () => {
  const view = await mountComponent(LearningCard, { learning: proposedLearning() });
  await view.click('Accept');
  return view;
};

const workingOn = (view: { page: HTMLElement }) => view.page.querySelector('.working .said');

describe('an action shown at work until a reload lands', () => {
  test('gives the buttons back on a task a newer load replaced before its own reload answered', async () => {
    const view = await submitted();
    await view.update({ task: triaged });
    expect(workingOn(view)?.textContent).toContain('Submitting');
    end(false);
    await drawn();
    expect(workingOn(view)).toBeNull();
    expect(view.page.querySelector('.controls')?.classList.contains('away')).toBe(false);
    await view.close();
  });

  test('gives the buttons back on a learning a newer refresh replaced before its own answered', async () => {
    const view = await accepted();
    await view.update({ learning: proposedLearning() });
    expect(workingOn(view)?.textContent).toContain('Accepting');
    end(false);
    await drawn();
    expect(workingOn(view)).toBeNull();
    await view.close();
  });

  test('stays when the reload failed, until a later one replaces the task', async () => {
    const view = await submitted();
    end(false);
    await drawn();
    expect(workingOn(view)?.textContent).toContain('Submitting');
    await view.update({ task: triaged });
    expect(workingOn(view)).toBeNull();
    await view.close();
  });

  test('a question being handed on is not answered too, even when the reload failed', async () => {
    const view = await mountComponent(ActionPanel, {
      task: taskDetail({
        blocked: {
          question: 'Which name?',
          askedOf: 'you',
          needs: [],
          options: [],
          version: 3,
          handTo: [{ id: 'gio', name: 'Gio' }]
        },
        actions: ['answer', 'hand_question']
      }),
      onchanged: reload,
      onwatch: () => {}
    });
    const select = view.page.querySelector('select')!;
    select.value = 'gio';
    select.dispatchEvent(new document.defaultView!.Event('change', { bubbles: true }));
    await drawn();
    await view.click('Hand on');
    end(false);
    await drawn();
    expect(workingOn(view)?.textContent).toContain('Handing on');
    expect(server.requests.map(({ body }) => body)).toEqual([
      { type: 'hand_question', memberId: 'gio' }
    ]);
    await view.close();
  });

  test('a hand-over that was refused keeps the member picked', async () => {
    server.restore();
    server = serve(() => Response.json({ error: 'try again' }, { status: 503 }));
    const view = await mountComponent(ActionPanel, {
      task: taskDetail({
        blocked: {
          question: 'Which name?',
          askedOf: 'you',
          needs: [],
          options: [],
          version: 3,
          handTo: [{ id: 'gio', name: 'Gio' }]
        },
        actions: ['hand_question']
      }),
      onchanged: reload,
      onwatch: () => {}
    });
    const select = view.page.querySelector('select')!;
    select.value = 'gio';
    select.dispatchEvent(new document.defaultView!.Event('change', { bubbles: true }));
    await drawn();
    await view.click('Hand on');
    end(true);
    await drawn();
    expect(view.page.querySelector('select')?.selectedOptions[0]?.textContent).toBe('Gio');
    expect(view.find('button', 'Hand on').disabled).toBe(false);
    await view.close();
  });

  test('nobody is picked any more once a reload leaves out the member who was', async () => {
    const handedTo = (...names: string[]) =>
      taskDetail({
        blocked: {
          question: 'Which name?',
          askedOf: 'you',
          needs: [],
          options: [],
          version: 3,
          handTo: names.map((name) => ({ id: name, name }))
        },
        actions: ['hand_question']
      });
    const view = await mountComponent(ActionPanel, {
      task: handedTo('Gio', 'Bo'),
      onchanged: reload,
      onwatch: () => {}
    });
    const picked = () => view.page.querySelector('select')!;
    picked().value = 'Gio';
    picked().dispatchEvent(new document.defaultView!.Event('change', { bubbles: true }));
    await drawn();
    expect(view.find('button', 'Hand on').disabled).toBe(false);
    await view.update({ task: handedTo('Bo') });
    expect(picked().selectedOptions[0]?.textContent).toBe('Choose a member');
    expect(view.find('button', 'Hand on').disabled).toBe(true);
    await view.close();
  });

  test('a model just forced cannot be picked again until a reload shows it', async () => {
    const task = taskDetail({
      actions: ['force_model'],
      modelTiers: [{ tier: 'opus', label: 'Opus' }]
    });
    const view = await mountComponent(ModelForce, { task, onchanged: reload });
    const select = view.page.querySelector('select')!;
    select.value = 'opus';
    select.dispatchEvent(new document.defaultView!.Event('change', { bubbles: true }));
    await drawn();
    end(false);
    await drawn();
    expect(select.disabled).toBe(true);
    await view.update({ task: { ...task, forcedModel: { tier: 'opus', label: 'Opus' } } });
    expect(select.disabled).toBe(false);
    await view.close();
  });

  test('a check just recorded keeps its form until a reload shows it', async () => {
    const checklist = {
      checklist: ['Open the page'],
      userVisible: true,
      headSha: 'abc',
      checks: [],
      outcomes: [{ value: 'ok', label: 'Works' }],
      canCheck: true
    };
    const view = await mountComponent(Checklist, {
      view: checklist,
      beforeAfter: [],
      path: '/checks',
      onchanged: reload
    });
    await view.click('Check');
    await view.write(view.page.querySelector<HTMLInputElement>('input.field')!, 'It opens');
    await view.click('Record');
    end(false);
    await drawn();
    expect(view.find('button', 'Record').disabled).toBe(true);
    await view.update({ view: { ...checklist } });
    expect(view.page.querySelector('form')).toBeNull();
    await view.close();
  });

  test('a model just forced stays held after a look at another tab', async () => {
    const task = taskDetail({
      actions: ['force_model'],
      modelTiers: [{ tier: 'opus', label: 'Opus' }]
    });
    let down = false;
    server.restore();
    server = serve(({ body }) => {
      if (body) down = true;
      return down && !body ? Response.json({ error: 'away' }, { status: 503 }) : task;
    });
    board.refresh = async () => false;
    const view = await mountComponent(TaskDrawer, { number: 1 });
    await view.click('Agent runs');
    const select = () => view.page.querySelector<HTMLSelectElement>('.model select')!;
    select().value = 'opus';
    select().dispatchEvent(new document.defaultView!.Event('change', { bubbles: true }));
    await drawn();
    await view.click('Summary');
    await view.click('Agent runs');
    expect([select().value, select().disabled]).toEqual(['opus', true]);
    await view.close();
  });

  test('a learning just accepted stays held after a look at another status', async () => {
    const { learnings } = board;
    board.learnings = [proposedLearning()];
    const view = await mountComponent(LearningsPage, {});
    view.page.querySelector<HTMLButtonElement>('article .btn.primary')!.click();
    await drawn();
    end(false);
    await drawn();
    await view.click('Accepted');
    await view.click('To decide');
    expect(workingOn(view)?.textContent).toContain('Accepting');
    await view.close();
    board.learnings = learnings;
  });

  test('a cancel sent while the task is merging stays at work, not asked to merge it', async () => {
    const view = await mountComponent(ActionPanel, {
      task: taskDetail({
        stage: 'merging',
        waitingOn: { kind: 'github', label: 'Merge on GitHub', me: true },
        actions: ['cancel']
      }),
      onchanged: reload,
      onwatch: () => {}
    });
    await view.click('Cancel this task');
    await view.write(view.page.querySelector<HTMLTextAreaElement>('textarea')!, 'Not needed.');
    await view.click('Cancel task');
    expect(workingOn(view)?.textContent).toContain('Cancelling');
    end(false);
    await drawn();
    expect(workingOn(view)?.textContent).toContain('Cancelling');
    await view.close();
  });
});
