import type { Payload, Sentences } from '#lib/event-sentences.ts';

const approved = (p: Payload): string => {
  if (p.merge === 'merged') return `approved and merged the pull request on GitHub as @${p.login}`;
  if (p.merge === 'auto_merge')
    return `approved the pull request on GitHub as @${p.login} and turned on auto-merge`;
  return `approved the pull request on GitHub as @${p.login}`;
};

/** GitHub's reason after what it refused, for whoever is sent it. */
const because = (refused: string, p: Payload): string =>
  p.error ? `${refused}: ${p.error}` : refused;

/**
 * The timeline's sentences for a task's pull request on GitHub: linked or closed, reviewed there,
 * approved there as a member, and merged or held.
 */
export const GITHUB_SENTENCES: Sentences = {
  pull_request_linked: (p) => `linked pull request #${p.pullRequest}`,
  pull_request_closed: (p) => `found pull request #${p.pullRequest} closed without a merge`,
  github_review_held: (p) =>
    `kept @${p.by}'s review from GitHub for the builder until the task is no longer on hold`,
  github_review_handled: (p) =>
    // A review sent on already has its `review_recorded` line.
    p.outcome === 'forwarded'
      ? null
      : `did not send @${p.by}'s held review to the builder: it no longer applies`,
  github_approved: approved,
  github_approval_failed: (p) => because(`could not approve on GitHub as @${p.login}`, p),
  github_auto_merge: (p) =>
    p.merge === 'merged' ? 'merged the pull request' : 'turned on auto-merge',
  github_auto_merge_failed: (p) =>
    because('could not turn on auto-merge, so a person merges it', p),
  github_auto_merge_cancelled: () => 'turned auto-merge off',
  github_copilot_review_requested: (p) =>
    // A request whose record was lost is not sent again once Copilot's review is there.
    p.outcome === 'already_reviewed'
      ? `found Copilot had already reviewed pull request #${p.pullRequest}, so did not ask again`
      : `asked Copilot to review pull request #${p.pullRequest} as @${p.login}`,
  github_copilot_review_failed: (p) =>
    because(`could not ask Copilot to review pull request #${p.pullRequest}`, p),
  awaiting_merge: (p) => `left pull request #${p.pullRequest} for a person to merge on GitHub`,
  merge_held: (p) =>
    `found commits nobody verified on pull request #${p.pullRequest}: do not merge it until they are reviewed`
};
