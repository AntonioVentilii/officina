import { describe, expect, test } from 'bun:test';
import {
  canAnswer,
  canAutoVerify,
  canSubmitRequest,
  type Command,
  type Member,
  type PlanInput,
  type Task
} from '../src';
import {
  CONFIG_YAML,
  PLAN,
  asAgent,
  asMember,
  createDriver,
  engine,
  loadConfig,
  newTask,
  owner,
  productContributor,
  watcher
} from './fixtures';

const atSpecReview = (changes: Partial<Task> = {}): Task => ({
  ...newTask('t1', owner.id),
  stage: 'spec_review',
  lane: 'standard',
  specVersion: 1,
  ...changes
});

const planned = (plan: Partial<PlanInput>, userVisible = false): Command => ({
  type: 'plan_approval',
  userVisible,
  plan: { ...PLAN, ...plan }
});

describe('what a plan adds to a gate', () => {
  const maintainer: Member = { id: 'marta', role: 'maintainer', domains: [] };
  const driver = createDriver([owner, maintainer, productContributor, watcher]);
  const PRODUCT = { requirement: { domain: 'product' }, reason: 'New words.' };
  const SECURITY = { requirement: { domain: 'security' }, reason: 'A new route.' };

  test('each approval once, however often it is asked for, and each domain on its own', () => {
    const extra = [PRODUCT, { ...PRODUCT, reason: 'Again.' }, SECURITY];
    const task = driver.step(atSpecReview(), planned({ extra }), asAgent('chooser'));
    expect(task.approvalPlans.spec_review?.extra).toEqual([PRODUCT, SECURITY]);
  });

  test('only members who may pass the gate are asked to check', () => {
    const verifiers = [productContributor.id, watcher.id, 'nobody'].map((memberId) => ({
      memberId,
      reason: 'Knows it.'
    }));
    const task = driver.step(atSpecReview(), planned({ verifiers }), asAgent('chooser'));
    expect(task.approvalPlans.spec_review?.verifiers.map(({ memberId }) => memberId)).toEqual([
      productContributor.id
    ]);
  });

  test('a plan may say that people will see the change', () => {
    const task = driver.step(atSpecReview(), planned({}, true), asAgent('chooser'));
    expect(task.userVisible).toBe(true);
  });
});

describe('small rules on a task', () => {
  test('a green result skips people only in a project that lets it', () => {
    const config = loadConfig(
      CONFIG_YAML.replace('version: 1', 'version: 1\nrelease: { on_merge: nothing }')
    );
    const letting = loadConfig(
      CONFIG_YAML.replace('version: 1', 'version: 1\nrelease: { on_merge: nothing }').replace(
        '  green:\n',
        '  green:\n    auto_verify: true\n'
      )
    );
    const verifying = {
      ...PLAN,
      depth: 'glance' as const,
      subject: 'sha:abc',
      merge: 'person' as const
    };
    const result = { lane: 'green' as const, guards: [], approvalPlans: { verifying } };
    expect(canAutoVerify(letting, result)).toBe(true);
    expect(canAutoVerify(config, result)).toBe(false);
    expect(canAutoVerify(letting, { ...result, approvalPlans: {} })).toBe(false);
  });

  test('who may no longer request neither sends on nor cancels what they asked for', () => {
    const driver = createDriver([owner, watcher]);
    const request = newTask('t1', watcher.id);
    const refused = { ok: false as const, error: 'not_allowed' as const };
    expect(driver.attempt(request, { type: 'submit_request' }, asMember(watcher))).toEqual(refused);
    expect(
      driver.attempt(request, { type: 'cancel', reason: 'Not needed.' }, asMember(watcher))
    ).toEqual(refused);
  });

  test('a request held on a question for somebody else is not sent on over it', () => {
    const request = newTask('t1', productContributor.id);
    const askedOf = (memberId: string): Task => ({
      ...request,
      blocked: { question: 'Which button?', askedOf: { memberId } }
    });
    expect(canSubmitRequest(askedOf(productContributor.id), owner)).toBe(true);
    expect(canSubmitRequest(askedOf(watcher.id), owner)).toBe(false);
  });

  test('nobody comments on a task they may not read', () => {
    const driver = createDriver([owner, productContributor]);
    const secret = atSpecReview({ guards: ['confidential'] });
    expect(
      driver.attempt(secret, { type: 'guard_words', text: 'Hi' }, asMember(productContributor))
    ).toEqual({ ok: false, error: 'not_allowed' });
  });

  test('a pull request merged early while the owner is asked waits for the owner', () => {
    const driver = createDriver([owner]);
    const held = atSpecReview({
      stage: 'reviewing',
      lane: 'green',
      headSha: 'abc',
      blocked: { question: 'May it be public?', askedOf: { role: 'owner' } }
    });
    const merge: Command = { type: 'merged', pullRequest: 7, by: null, at: null };
    expect(driver.step(held, merge, engine).blocked?.askedOf).toEqual({ role: 'owner' });
    expect(driver.step({ ...held, blocked: null }, merge, engine).blocked?.askedOf).toEqual({
      role: 'maintainer'
    });
  });

  test('a question for a domain is for the contributors who hold it, never a watcher', () => {
    const asked = { domain: 'product' };
    expect(canAnswer(productContributor, asked)).toBe(true);
    expect(canAnswer({ ...watcher, domains: ['product'] }, asked)).toBe(false);
  });
});
