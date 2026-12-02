import { loadDefinitions, type AgentDefinition } from './definitions';
import type { TierModels } from './models';

/**
 * The builder a trial runs: production's builder as `loadDefinitions` makes it, on the same model
 * and effort, under a name production never syncs or runs, so what production runs stays as it is.
 * It keeps the hash of the definition it copies, so it is written again only when that changes.
 */
export const trialBuilder = async (
  promptsDir: string,
  models: TierModels
): Promise<AgentDefinition> => {
  const production = (await loadDefinitions(promptsDir, models)).find(
    (definition) => definition.role === 'builder'
  )!;
  return { ...production, name: production.name.replace(/^officina-/, 'officina-trial-') };
};
