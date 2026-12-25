/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { timelineItems } from '../src/lib/timeline';
import type { Comment, TaskEvent, Via } from '../src/lib/types';

const at = (seconds: number) => new Date(Date.UTC(2026, 10, 20, 12) + seconds * 1000).toISOString();

const event = (type: string, extra: Partial<TaskEvent> = {}): TaskEvent => ({
  id: type,
  type,
  actor: 'Spec agent',
  actorKind: 'agent',
  actorRole: 'spec',
  via: null,
  payload: {},
  at: at(0),
  ...extra
});

const comment = (id: string, when: string): Comment => ({
  id,
  author: 'Ada',
  authorKind: 'member',
  via: null,
  body: 'Looks fine',
  at: when
});

/** What each entry reads as: a comment's id, or an event's sentences. */
const read = (events: readonly TaskEvent[], comments: readonly Comment[] = []) =>
  timelineItems(events, comments).map((item) =>
    item.kind === 'comment' ? item.comment.id : item.texts
  );

/** The one sentence an event reads as, or undefined when the timeline leaves it out. */
const says = (type: string, payload: TaskEvent['payload'] = {}) => {
  const [item] = timelineItems([event(type, { payload })], []);
  return item?.kind === 'event' ? item.texts[0] : undefined;
};

describe('timelineItems', () => {
  test('what one actor did at one moment is one entry, with every detail', () => {
    const items = timelineItems(
      [
        event('spec_versioned', { payload: { version: 1 } }),
        event('lane_changed', { payload: { to: 'green' }, at: at(1) }),
        event('changes_requested', { payload: { note: 'Shorter' }, at: at(1) })
      ],
      []
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      at: at(0),
      texts: ['wrote spec version 1', 'put it in the green lane', 'asked for changes'],
      details: [{ text: 'Shorter', typed: false }]
    });
  });

  test('another actor, another app or two seconds later starts a new entry', () => {
    const claude: Via = { id: 'c1', client: 'Claude', connection: '#1', label: 'via Claude' };
    const paused = event('paused', { actor: 'Ada', actorKind: 'member', actorRole: null });
    const later = { ...paused, type: 'resumed' };
    expect(read([paused, { ...later, actor: 'Bo' }])).toEqual([['paused it'], ['resumed it']]);
    expect(read([paused, { ...later, via: claude }])).toEqual([['paused it'], ['resumed it']]);
    expect(read([paused, { ...later, at: at(2) }])).toEqual([['paused it'], ['resumed it']]);
    expect(read([paused, later])).toEqual([['paused it', 'resumed it']]);
  });

  test('comments fall in between the events by time, and split what they interrupt', () => {
    const events = [event('paused'), event('resumed', { at: at(1.5) })];
    expect(read(events, [comment('late', at(9)), comment('between', at(1))])).toEqual([
      ['paused it'],
      'between',
      ['resumed it'],
      'late'
    ]);
  });

  test('an event with nothing to say is left out, and one it does not know shows its type', () => {
    expect(says('assigned')).toBeUndefined();
    expect(says('github_review_handled', { outcome: 'forwarded', by: 'octo' })).toBeUndefined();
    expect(says('something_new')).toBe('something new');
  });

  test('a question shows in full below its line', () => {
    expect(
      timelineItems([event('blocked', { payload: { blocked: { question: 'Which name?' } } })], [])
    ).toMatchObject([
      { texts: ['asked a question'], details: [{ text: 'Which name?', typed: false }] }
    ]);
  });
});

describe('the sentences timelineItems gathers', () => {
  test('a stage, a gate and a lane read in plain words', () => {
    expect(says('stage_changed', { to: 'spec_review' })).toBe('moved it to Plan to approve');
    expect(says('approval_recorded', { gate: 'verifying', satisfied: true })).toBe(
      'approved the result'
    );
    expect(says('approval_recorded', { gate: 'spec_review', satisfied: false })).toBe(
      'approved the spec, more approvals needed'
    );
    expect(says('lane_changed', { from: 'green', to: 'red' })).toBe(
      'moved it from the green lane to red'
    );
  });

  test('a push counts its files only for those who are sent the paths', () => {
    const push = { headSha: 'abcdef0123', diffLines: 12 };
    expect(says('pushed', { ...push, changedPaths: ['a', 'b'] })).toBe(
      'pushed abcdef0 (12 lines in 2 files)'
    );
    expect(says('pushed', { ...push, outside: true })).toBe(
      'took in abcdef0, pushed on GitHub from outside Officina, (12 lines)'
    );
  });

  test('a tripped guardrail gives its details, or else its name', () => {
    expect(says('guardrail_tripped', { guardrail: 'red_paths' })).toBe('stopped it: red paths');
    expect(says('guardrail_tripped', { guardrail: 'red_paths', details: 'touches CI' })).toBe(
      'stopped it: touches CI'
    );
    expect(says('guardrail_tripped', { guardrail: 'unlisted_files' })).toBe(
      'sent it back: new files its catalog does not list'
    );
  });

  test('an approval on GitHub says what it also did there, and a failed one why', () => {
    const login = 'octo';
    expect(says('github_approved', { login, merge: 'merged' })).toBe(
      'approved and merged the pull request on GitHub as @octo'
    );
    expect(says('github_approved', { login, merge: 'auto_merge' })).toBe(
      'approved the pull request on GitHub as @octo and turned on auto-merge'
    );
    expect(says('github_approved', { login })).toBe('approved the pull request on GitHub as @octo');
    expect(says('github_approval_failed', { login, error: 'no access' })).toBe(
      'could not approve on GitHub as @octo: no access'
    );
  });
});

test('each text says whether a person typed it, also in what was done at one moment', () => {
  const engine = { actor: 'Officina', actorKind: 'engine', actorRole: null } as const;
  const [pushAndReview, byAgent, byMember] = timelineItems(
    [
      event('stage_changed', { ...engine, payload: { from: 'verifying', to: 'reviewing' } }),
      event('review_recorded', {
        ...engine,
        payload: { reviewer: 'github', by: 'ada', verdict: 'changes', notes: 'One\nTwo' },
        at: at(1)
      }),
      event('review_recorded', {
        payload: { reviewer: 'reviewer_spec', verdict: 'changes', notes: 'Three' },
        at: at(60)
      }),
      event('changes_requested', {
        actor: 'Ada',
        actorKind: 'member',
        actorRole: null,
        payload: { note: 'Four\nFive' },
        at: at(120)
      })
    ],
    []
  );
  expect(pushAndReview).toMatchObject({ details: [{ text: 'One\nTwo', typed: true }] });
  expect(byAgent).toMatchObject({ details: [{ text: 'Three', typed: false }] });
  expect(byMember).toMatchObject({ details: [{ text: 'Four\nFive', typed: true }] });
});
