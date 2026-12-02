import { describe, expect, test } from 'bun:test';
import { PINNED_MODELS, PROMPTS_DIR, loadDefinitions, syncByName, trialBuilder } from '../src';
import { createFakePort } from './fake-port';

describe('the trial builder', () => {
  test('is the production builder under a trial name', async () => {
    const [builder, definitions] = await Promise.all([
      trialBuilder(PROMPTS_DIR, PINNED_MODELS),
      loadDefinitions(PROMPTS_DIR, PINNED_MODELS)
    ]);
    const production = definitions.find((definition) => definition.role === 'builder')!;

    expect(builder).toEqual({ ...production, name: 'officina-trial-builder' });
    expect(definitions.map((definition) => definition.name)).not.toContain(builder.name);
  });

  test('is written once, and nothing is written on a second sync', async () => {
    const port = createFakePort(() => []);
    const builder = await trialBuilder(PROMPTS_DIR, PINNED_MODELS);

    const first = await syncByName(port, builder);
    const second = await syncByName(port, builder);

    expect(port.agentWrites.map(({ agent }) => agent.name)).toEqual(['officina-trial-builder']);
    expect(second).toEqual(first);
  });
});
