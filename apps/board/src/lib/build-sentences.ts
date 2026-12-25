import type { Payload, Sentences } from '#lib/event-sentences.ts';

const shortSha = (sha: unknown) => String(sha).slice(0, 7);

// Contributors and watchers get no paths, quoted text or error details (`payloadFor` in the API).
const pushed = (p: Payload): string => {
  const what = p.outside
    ? `took in ${shortSha(p.headSha)}, pushed on GitHub from outside Officina,`
    : `pushed ${shortSha(p.headSha)}`;
  return Array.isArray(p.changedPaths)
    ? `${what} (${p.diffLines} lines in ${p.changedPaths.length} files)`
    : `${what} (${p.diffLines} lines)`;
};

/** What stopped the work, with what it found for whoever is sent it: a list of paths, or a limit. */
const tripped = (p: Payload): string => {
  if (p.guardrail === 'unlisted_files') return 'sent it back: new files its catalog does not list';
  const name = String(p.guardrail).replaceAll('_', ' ');
  return p.details ? `stopped it, ${name}: ${p.details}` : `stopped it: ${name}`;
};

/**
 * The timeline's sentences for the build and what checks it: pushes, reviews, guardrails, failing
 * checks and the checklist people go through.
 */
export const BUILD_SENTENCES: Sentences = {
  assigned: () => null,
  pushed,
  build_unchanged: (p) =>
    `checked the review and kept ${shortSha(p.headSha)}: nothing needed a change`,
  head_carried: (p) =>
    `took in ${shortSha(p.headSha)}, an update with the same change, keeping its review and verification`,
  review_recorded: (p) => (p.verdict === 'approve' ? 'approved the change' : 'asked for changes'),
  guardrail_tripped: tripped,
  diff_allowed: (p) => `allowed this task up to ${p.lines} lines, over the ${p.lane} lane limit`,
  ci_failed: () => 'reported failing checks',
  checklist_posted: (p) => `posted the checklist on pull request #${p.pullRequest}`,
  checklist_checked: (p) => `checked item ${Number(p.item) + 1} of the checklist: ${p.outcome}`
};
