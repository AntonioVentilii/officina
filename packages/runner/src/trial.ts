import { loadDefinitions, type AgentDefinition, type RunnerRole } from './definitions';
import type { TierModels } from './models';

/**
 * The agent a trial runs for a role: production's as `loadDefinitions` makes it, on the same model
 * and effort, under a name production never syncs or runs, so what production runs stays as it is.
 * It keeps the hash of the definition it copies, so it is written again only when that changes.
 */
export const trialAgent = async (
  promptsDir: string,
  models: TierModels,
  role: RunnerRole
): Promise<AgentDefinition> => {
  const production = (await loadDefinitions(promptsDir, models)).find(
    (definition) => definition.role === role
  )!;
  return { ...production, name: production.name.replace(/^officina-/, 'officina-trial-') };
};
