import { describe, expect, test } from 'bun:test';
import { PINNED_MODELS, PROMPTS_DIR, loadDefinitions, syncByName, trialAgent } from '../src';
import { createFakePort } from './fake-port';

describe('a trial agent', () => {
  test.each([
    ['builder', 'officina-trial-builder'],
    ['interviewer', 'officina-trial-interviewer'],
    ['chooser', 'officina-trial-chooser'],
    ['reviewer_spec', 'officina-trial-reviewer-spec'],
    ['learner', 'officina-trial-learner']
  ] as const)('is the production %s under a trial name', async (role, name) => {
    const [agent, definitions] = await Promise.all([
      trialAgent(PROMPTS_DIR, PINNED_MODELS, role),
      loadDefinitions(PROMPTS_DIR, PINNED_MODELS)
    ]);
    const production = definitions.find((definition) => definition.role === role)!;

    expect(agent).toEqual({ ...production, name });
    expect(definitions.map((definition) => definition.name)).not.toContain(agent.name);
  });

  test.each(['builder', 'reviewer_spec'] as const)(
    'the %s is written once, and nothing is written on a second sync',
    async (role) => {
      const port = createFakePort(() => []);
      const agent = await trialAgent(PROMPTS_DIR, PINNED_MODELS, role);

      const first = await syncByName(port, agent);
      const second = await syncByName(port, agent);

      expect(port.agentWrites.map((write) => write.agent.name)).toEqual([agent.name]);
      expect(second).toEqual(first);
    }
  );

  test('a changed definition is a new version of the same agent', async () => {
    const port = createFakePort(() => []);
    const agent = await trialAgent(PROMPTS_DIR, PINNED_MODELS, 'builder');
    const first = await syncByName(port, agent);
    const second = await syncByName(port, { ...agent, hash: 'changed' });
    expect(second.id).toBe(first.id);
    expect(second.version).not.toBe(first.version);
    expect(port.agentWrites.map((write) => write.id)).toEqual([null, first.id]);
  });
});
