import type { Card, Learning, Me, Stage, TaskDetail } from '../src/lib/types';

/** A task as the API sends its card, at a stage where it waits on nobody here. */
export const card = (number: number, stage: Stage, extra: Partial<Card> = {}): Card => ({
  number,
  title: `Task ${number}`,
  stage,
  lane: 'standard',
  blocked: null,
  paused: false,
  userVisible: false,
  requester: 'Ada',
  pullRequest: null,
  costCents: null,
  forcedModel: null,
  running: [],
  fixRounds: 0,
  specVersion: 1,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  stageSince: '2026-01-01T00:00:00Z',
  autoVerified: false,
  autoMergeOn: false,
  learningPullRequests: [],
  handingIn: null,
  waitingOn: { kind: 'agent', label: 'An agent works on it', me: false },
  guards: [],
  ...extra
});

/** A task as the API sends its detail: a request nobody has done anything with yet. */
export const taskDetail = (extra: Partial<TaskDetail> = {}): TaskDetail => ({
  ...card(1, 'triage'),
  title: 'Rename settings',
  waitingOn: { kind: 'people', label: 'Waiting on you', me: true },
  blocked: null,
  repo: null,
  branch: 'officina/1',
  pullRequestUrl: null,
  headSha: null,
  mergedEarly: null,
  allowance: null,
  request: null,
  comments: [],
  specs: [],
  events: [],
  runs: [],
  modelTiers: [],
  plan: null,
  people: {
    requester: 'Ada',
    gates: [],
    build: { by: 'agent', reason: null, who: [] },
    merge: { by: 'person', who: [] }
  },
  approval: null,
  checklist: null,
  actions: [],
  proposal: null,
  ...extra
});

/** A learning waiting for a maintainer's decision. */
export const proposedLearning = (extra: Partial<Learning> = {}): Learning => ({
  id: 'l1',
  title: 'Name the file',
  lesson: 'Say which file.',
  evidence: 'Task 1',
  target: 'agent',
  file: 'agents/spec.md',
  find: null,
  text: 'Say which file.',
  status: 'proposed',
  taskNumber: 1,
  taskTitle: null,
  decidedBy: null,
  decidedAt: null,
  decisionNote: null,
  prNumber: null,
  prUrl: null,
  prState: null,
  rewrite: null,
  rewrittenAt: null,
  duplicateOf: null,
  createdAt: '2026-01-01T00:00:00Z',
  canDecide: true,
  deciding: null,
  ...extra
});

/** The signed-in member, an owner of one project. */
export const signedIn = (extra: Partial<Me> = {}): Me => ({
  member: { id: 'm1', name: 'Ada', email: 'ada@example.com' },
  projects: [
    {
      id: 'p1',
      name: 'Shop',
      repo: 'octo/shop',
      role: 'owner',
      domains: [],
      look: 'modernista',
      can: ['see', 'request', 'comment', 'see_runs', 'decide_learnings'],
      interviews: null
    }
  ],
  github: null,
  githubAvailable: false,
  connectorUrl: '',
  limits: {
    title: { min: 1, max: 100 },
    prTitle: { min: 1, max: 100 },
    prBody: 100,
    memberName: 100
  },
  ...extra
});
