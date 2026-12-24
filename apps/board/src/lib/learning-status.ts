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
