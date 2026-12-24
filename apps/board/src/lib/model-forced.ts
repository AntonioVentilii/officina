import type { Sentences } from '#lib/event-sentences.ts';
import type { ModelTierOption } from '#lib/types.ts';

/** What forcing a tier means for the task's steps, with what it leaves on a stronger one. */
export const forEveryStep = ({ label, except }: ModelTierOption): string =>
  `${label} for every step${except && `; ${except}`}`;

/**
 * The timeline's sentence for a tier forced on a task, or given back to the rule. Contributors read
 * no tier (`payloadFor` in the API): the model is a detail of the runs, which they do not see.
 */
export const MODEL_SENTENCES: Sentences = {
  model_forced: (payload) =>
    payload.to === undefined
      ? 'changed the model its agents run on'
      : payload.to === null
        ? 'gave the choice of model back to the rule'
        : `forced ${String(payload.to)} on its agents`
};
