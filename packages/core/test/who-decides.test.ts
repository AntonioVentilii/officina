import { describe, expect, test } from 'bun:test';
import {
  AGENT_ROLES,
  STAGES,
  decide,
  memberActor,
  type Actor,
  type ApprovalProposal,
  type Blocked,
  type Command,
  type Member,
  type Stage,
  type Task
} from '../src';
import {
  PLAN,
  asAgent,
  asMember,
  engine,
  loadConfig,
  newTask,
  owner,
  productContributor,
  watcher
} from './fixtures';

const maintainer: Member = { id: 'marta', role: 'maintainer', domains: [] };
const developer: Member = { id: 'dev', role: 'contributor', domains: ['developer'] };

const MEMBERS = { owner, maintainer, developer, product: productContributor, watcher };
const VIA = { grantId: 'grant-1', name: 'Claude' };

/** Everyone who may act on a task, by the name the table below uses. */
const ACTORS: readonly (readonly [string, Actor])[] = [
  ...Object.entries(MEMBERS).map(([name, member]) => [name, asMember(member)] as const),
  ['Claude for the owner', memberActor(owner.id, VIA)],
  ['engine', engine],
  ...AGENT_ROLES.map((role) => [role, asAgent(role)] as const)
];

const OPEN = STAGES.slice(0, STAGES.indexOf('done'));
const IN_REVIEW: readonly Stage[] = ['reviewing', 'choosing', 'verifying', 'merging'];
const WITH_SPEC: readonly Stage[] = ['spec_review', 'ready', 'building', ...IN_REVIEW];

/** A request somebody else opened, as it stands at a stage with nothing holding it. */
const taskAt = (stage: Stage): Task => ({
  ...newTask('t1', 'somebody'),
  stage,
  lane: stage === 'request' || stage === 'triage' ? null : 'standard',
  specVersion: WITH_SPEC.includes(stage) ? 1 : 0,
  headSha: IN_REVIEW.includes(stage) ? 'abc' : null,
  assignee:
    stage === 'building' || IN_REVIEW.includes(stage) ? { kind: 'agent', role: 'builder' } : null,
  approvalPlans: {
    spec_review: { ...PLAN, subject: 'spec:1', merge: 'person' },
    verifying: { ...PLAN, subject: 'sha:abc', merge: 'person' }
  }
});

const HEAD = {
  headSha: 'def',
  changedPaths: ['src/a.ts'],
  addedPaths: [],
  catalogPages: {},
  diffLines: 4
};
const HELD_BY_DEVELOPER: Partial<Task> = { assignee: { kind: 'member', memberId: developer.id } };
const asked = (role: 'owner' | 'maintainer'): Blocked => ({
  question: 'Which one?',
  askedOf: { role }
});
const PROPOSED: readonly ApprovalProposal[] = [
  { gate: 'spec_review', subject: 'spec:1', memberId: owner.id, via: VIA },
  { gate: 'verifying', subject: 'sha:abc', memberId: owner.id, via: VIA }
];

interface Rule {
  readonly command: Command;
  /** What the task must be like besides its stage, for anyone to be let through. */
  readonly given?: Partial<Task>;
  readonly proposals?: readonly ApprovalProposal[];
  readonly at: readonly Stage[];
  readonly by: readonly string[];
}

const STEERS = ['owner', 'maintainer', 'Claude for the owner'];
const BUILDS = ['owner', 'maintainer', 'developer', 'Claude for the owner'];
const COMMENTS = ['owner', 'maintainer', 'developer', 'product', 'Claude for the owner'];

const RULES: Readonly<Record<string, Rule>> = {
  'send a request': {
    command: { type: 'submit_request' },
    at: ['request'],
    by: [...STEERS, 'interviewer']
  },
  accept: { command: { type: 'accept' }, at: ['triage'], by: STEERS },
  decline: { command: { type: 'decline', reason: 'No.' }, at: ['triage'], by: STEERS },
  'write the spec': {
    command: { type: 'post_spec', predictedPaths: ['src/a.ts'], userVisible: false },
    at: ['speccing'],
    by: [...COMMENTS, 'spec']
  },
  'plan the approval': {
    command: { type: 'plan_approval', userVisible: false, plan: PLAN },
    at: ['spec_review'],
    by: ['engine', 'chooser']
  },
  approve: {
    command: { type: 'approve' },
    at: ['spec_review', 'verifying'],
    by: ['owner', 'maintainer', 'developer', 'product']
  },
  'propose an approval': {
    command: { type: 'propose_approval' },
    at: ['spec_review', 'verifying'],
    by: ['Claude for the owner']
  },
  'discard a proposal': {
    command: { type: 'discard_proposal' },
    proposals: PROPOSED,
    at: ['spec_review', 'verifying'],
    by: ['owner', 'Claude for the owner']
  },
  'ask for changes': {
    command: { type: 'request_changes', note: 'Shorter.' },
    at: ['spec_review', 'verifying'],
    by: STEERS
  },
  'keep a split whole': {
    command: { type: 'keep_whole' },
    given: { splitProposed: true },
    at: ['spec_review'],
    by: STEERS
  },
  'dispatch a build': {
    command: {
      type: 'dispatch',
      assignee: { kind: 'agent', role: 'builder' },
      openInLane: 0
    },
    at: ['ready'],
    by: ['engine']
  },
  'claim a build': { command: { type: 'claim' }, at: ['ready', 'building'], by: BUILDS },
  'hand a build back': {
    command: { type: 'release' },
    given: HELD_BY_DEVELOPER,
    at: ['building'],
    by: BUILDS
  },
  'push as the agent': { command: { type: 'push', ...HEAD }, at: ['building'], by: ['builder'] },
  'push as the member who holds the build': {
    command: { type: 'push', ...HEAD },
    given: HELD_BY_DEVELOPER,
    at: ['building'],
    by: ['developer']
  },
  'finish a round unchanged': {
    command: { type: 'unchanged', note: 'Nothing to change.' },
    given: { headSha: 'abc' },
    at: ['building'],
    by: ['builder']
  },
  review: {
    command: { type: 'review', verdict: 'approve', notes: '' },
    at: ['reviewing'],
    by: [...STEERS, 'reviewer_spec', 'reviewer_correctness']
  },
  'choose the checks': {
    command: { type: 'choose', userVisible: false, plan: PLAN },
    at: ['choosing'],
    by: [...STEERS, 'engine', 'chooser']
  },
  'record a merge': {
    command: { type: 'merged', pullRequest: 7, by: null, at: null },
    at: IN_REVIEW,
    by: ['engine']
  },
  'close a task merged early': {
    command: { type: 'close_merged', reason: 'It is what was asked.' },
    given: {
      mergedEarly: { pullRequest: 7, by: null, at: null, stage: 'reviewing' },
      blocked: asked('maintainer')
    },
    at: OPEN,
    by: STEERS
  },
  'record a failed check': {
    command: { type: 'ci_failed', headSha: 'abc', details: 'lint' },
    at: IN_REVIEW,
    by: ['engine']
  },
  'record a closed pull request': {
    command: { type: 'pull_request_closed', pullRequest: 7 },
    at: IN_REVIEW,
    by: ['engine']
  },
  'record a review on GitHub': {
    command: {
      type: 'github_review',
      headSha: 'abc',
      by: 'octocat',
      source: { reviewId: 1 },
      notes: 'Rename it.',
      overviewOnly: false
    },
    at: IN_REVIEW,
    by: ['engine']
  },
  'take in a push from outside': {
    command: { type: 'outside_push', ...HEAD },
    at: IN_REVIEW,
    by: ['engine']
  },
  'hold for spend': {
    command: { type: 'hold_for_spend', spentCents: 3000, limitCents: 2000 },
    at: OPEN,
    by: ['engine']
  },
  'ask a question': {
    command: { type: 'block', question: 'Which one?', askedOf: { role: 'maintainer' } },
    at: OPEN,
    by: [...COMMENTS, 'engine', ...AGENT_ROLES]
  },
  'add a question': {
    command: { type: 'add_question', question: 'Which one?', askedOf: { role: 'maintainer' } },
    at: OPEN,
    by: ['engine']
  },
  answer: {
    command: { type: 'answer', text: 'The first.' },
    given: { blocked: asked('maintainer') },
    at: OPEN,
    by: STEERS
  },
  'hand a question on': {
    command: { type: 'hand_question', memberId: maintainer.id },
    given: { blocked: asked('owner') },
    at: OPEN,
    by: ['owner', 'Claude for the owner']
  },
  comment: { command: { type: 'guard_words', text: 'Thanks.' }, at: OPEN, by: COMMENTS },
  pause: { command: { type: 'pause' }, at: OPEN, by: STEERS },
  resume: { command: { type: 'resume' }, given: { paused: true }, at: OPEN, by: STEERS },
  'force the model': { command: { type: 'force_model', tier: 'opus' }, at: OPEN, by: STEERS },
  cancel: { command: { type: 'cancel', reason: 'Not needed.' }, at: OPEN, by: STEERS },
  'close with the sub-tasks': {
    command: { type: 'close_parent', subtasks: [2] },
    at: OPEN,
    by: ['engine']
  }
};

describe('who may do what, and at which stage', () => {
  const config = loadConfig();

  for (const [what, { command, given, proposals = [], at, by }] of Object.entries(RULES))
    test(`${what}: only these actors, only at these stages`, () => {
      const letThrough = (stage: Stage) =>
        ACTORS.filter(
          ([, actor]) =>
            decide({ ...taskAt(stage), ...given }, command, actor, {
              config,
              members: Object.values(MEMBERS),
              approvals: [],
              onboardingOpen: false,
              // Only what waits at the task's own gate is open, as `openProposals` gives it.
              proposals: proposals.filter(({ gate }) => gate === stage)
            }).ok
        ).map(([name]) => name);
      const found = Object.fromEntries(STAGES.map((stage) => [stage, letThrough(stage).sort()]));
      const expected = STAGES.map((stage) => [stage, at.includes(stage) ? [...by].sort() : []]);
      expect(found).toEqual(Object.fromEntries(expected));
    });
});
