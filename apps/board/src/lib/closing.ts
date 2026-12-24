import type { Sentences } from '#lib/event-sentences.ts';
import { dateTime } from '#lib/format.ts';

/** How the timeline says a task was closed, by the stage it was closed to. */
const CLOSED_AS: Readonly<Record<string, string>> = {
  declined: 'declined it',
  cancelled: 'cancelled it',
  done: 'closed it as done'
};

/**
 * The timeline's sentences for how a task closed: declined, cancelled or closed as done with a
 * reason, and a pull request merged on GitHub before people verified it, with who merged it and
 * when, if GitHub said.
 */
export const CLOSING_SENTENCES: Sentences = {
  closed: (payload) => {
    // Whoever may not read a confidential task gets no reason.
    const reason = payload.reason ? `: ${String(payload.reason)}` : '';
    return `${CLOSED_AS[String(payload.stage)] ?? 'closed it'}${reason}`;
  },
  pull_request_merged_early: (payload) => {
    const by = payload.by ? ` by @${String(payload.by)}` : '';
    const at = typeof payload.at === 'string' ? ` at ${dateTime(payload.at)}` : '';
    return `found pull request #${String(payload.pullRequest)} merged on GitHub${by}${at}, before people verified it`;
  }
};
