import type { Payload, Sentences } from '#lib/event-sentences.ts';
import { plural } from '#lib/format.ts';

const shortSha = (sha: unknown) => String(sha).slice(0, 7);

// Contributors and watchers get no paths, quoted text or error details (`payloadFor` in the API).
const pushed = (p: Payload): string => {
  const what = p.outside
    ? `took in ${shortSha(p.headSha)}, pushed on GitHub from outside Officina,`
    : `pushed ${shortSha(p.headSha)}`;
  // What the API records when GitHub cut the list of files short, so nobody knows the size.
  if (p.diffLines === Number.MAX_SAFE_INTEGER) return `${what} (more files than GitHub lists)`;
  const lines = plural(Number(p.diffLines), 'line');
  return Array.isArray(p.changedPaths)
    ? `${what} (${lines} in ${plural(p.changedPaths.length, 'file')})`
    : `${what} (${lines})`;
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
  guardrail_tripped: (p) =>
    p.guardrail === 'unlisted_files'
      ? 'sent it back: new files its catalog does not list'
      : `stopped it: ${p.details ?? String(p.guardrail).replaceAll('_', ' ')}`,
  diff_allowed: (p) =>
    `allowed this task up to ${plural(Number(p.lines), 'line')}, over the ${p.lane} lane limit`,
  ci_failed: () => 'reported failing checks',
  checklist_posted: (p) => `posted the checklist on pull request #${p.pullRequest}`,
  checklist_checked: (p) => `checked item ${Number(p.item) + 1} of the checklist: ${p.outcome}`
};
