import { ago, dateTime } from '#lib/format.ts';
import type { MemberActivity } from '#lib/types.ts';

/** An invite link just made: only the page that made it holds its address. */
export interface InviteLink {
  readonly url: string;
  readonly validDays: number;
  /** The time the API gives it, once the members are read again. */
  readonly madeAt?: string | undefined;
}

/** Whether the link still signs the member in: they have not yet, and no later link replaced it. */
export const stillSignsIn = (link: InviteLink, member: MemberActivity): boolean =>
  member.invitable && (link.madeAt === undefined || link.madeAt === member.link?.createdAt);

/** The link with the time the API gives it, from the members as read after it was made. */
export const dated = (
  link: InviteLink,
  memberId: string,
  members: readonly MemberActivity[]
): InviteLink => ({ ...link, madeAt: members.find(({ id }) => id === memberId)?.link?.createdAt });

/** Where a member's latest link on record stands, in words. */
export const linkText = (link: MemberActivity['link'], now: number): string => {
  if (!link) return 'No link on record';
  if (link.usedAt) return `Used ${ago(link.usedAt, now)}`;
  if (link.state === 'expired') return `Expired ${ago(link.expiresAt, now)}`;
  return `Pending, valid until ${dateTime(link.expiresAt)}`;
};
