import type { Learning } from '#lib/types.ts';

/** Where a learning stands, in a word, and how loud its pill is. */
export const LEARNING_STATUS: Readonly<
  Record<Learning['status'], { readonly label: string; readonly tone: string }>
> = {
  proposed: { label: 'Proposed', tone: 'accent' },
  accepted: { label: 'Accepted', tone: 'info' },
  applied: { label: 'Applied', tone: 'ok' },
  rejected: { label: 'Rejected', tone: '' }
};

/**
 * Whether accepting a learning opens a pull request on the project: an edit to Officina's own prompts
 * stays on the board (`editsProject` in core).
 */
export const opensPullRequest = ({ target }: Pick<Learning, 'target'>): boolean =>
  target !== 'agent';
