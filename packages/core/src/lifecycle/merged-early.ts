import { utcMinute } from '../words';
import type { Stage } from './stages';

/** The task's pull request merged on GitHub before the task reached `merging`, as GitHub reported it. */
export interface MergedEarly {
  readonly pullRequest: number;
  /** The GitHub login that merged it; null when GitHub names nobody. */
  readonly by: string | null;
  /** When GitHub merged it (ISO 8601); null when GitHub did not say. */
  readonly at: string | null;
  /** The stage the task was at. */
  readonly stage: Stage;
}

/**
 * The words that say a pull request merged before people verified it, the one place they are
 * written: the task's question, the board, `show_task` and the CLI all read them.
 */
export const mergedEarlyText = (merged: MergedEarly): string => {
  const by = merged.by ? ` by @${merged.by}` : '';
  const at = merged.at ? ` at ${utcMinute(new Date(merged.at))}` : '';
  return `Pull request #${merged.pullRequest} was merged on GitHub${by}${at}, before people verified it (the task was at ${merged.stage}).`;
};
