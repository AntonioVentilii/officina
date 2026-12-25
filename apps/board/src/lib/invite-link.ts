import { ago, dateTime } from '#lib/format.ts';
import type { MemberActivity } from '#lib/types.ts';

/** An invite link just made: only the page that made it holds its address. */
export interface InviteLink {
  readonly url: string;
  readonly validDays: number;
  readonly madeAt: string;
}

/**
 * Whether the link still signs the member in: they have not yet, and no later link replaced it. The
 * member's link on record is an older one until the members are read again.
 */
export const stillSignsIn = (link: InviteLink, member: MemberActivity): boolean =>
  member.invitable && (!member.link || member.link.createdAt <= link.madeAt);

/** Where a member's latest link on record stands, in words. */
export const linkText = (link: MemberActivity['link'], now: number): string => {
  if (!link) return 'No link on record';
  if (link.usedAt) return `Used ${ago(link.usedAt, now)}`;
  if (link.state === 'expired') return `Expired ${ago(link.expiresAt, now)}`;
  return `Pending, valid until ${dateTime(link.expiresAt)}`;
};
