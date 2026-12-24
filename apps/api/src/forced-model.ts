import { MODEL_TIERS, MODEL_TIER_LABELS, isModelTier, type ModelTier } from '@officina/core';
import { rolesAbove } from '@officina/engine';
import { roleLabel } from './labels';
import { TaskCommandError } from './task-errors';

/** The word the CLI and the Claude connector take for "no tier forced: the rule picks". */
export const BY_RULE = 'rule';

/** The tiers a person may name, and the rule, as the CLI and the connector take them. */
export const MODEL_CHOICES = [...MODEL_TIERS, BY_RULE] as const;

/** A tier the CLI or the connector named, or `null` for the rule; anything else is refused. */
export const forcedTierFrom = (word: string): ModelTier | null => {
  if (word === BY_RULE) return null;
  if (isModelTier(word)) return word;
  throw new TaskCommandError(`the tier is one of ${MODEL_CHOICES.join(', ')}`, 400);
};

/** What of a task's work stays on a stronger tier than the one forced, for the end of a sentence. */
const keptStronger = (forced: ModelTier): string =>
  rolesAbove(forced)
    .map(([role, tier]) => `; ${roleLabel(role)} stays on ${MODEL_TIER_LABELS[tier]}`)
    .join('');

/** The model a task's agents run on, as `task show` and the connector's `show_task` say it. */
export const modelLine = (forced: ModelTier | null): string =>
  forced
    ? `Model: ${MODEL_TIER_LABELS[forced]} for every agent step, forced by a maintainer${keptStronger(forced)}`
    : 'Model: chosen by rule for each agent step';
