import {
  FORMER_MEMBER,
  outranks,
  type AgentRole,
  type Blocked,
  type Requirement
} from '@officina/core';

const ROLE_LABELS: Record<AgentRole, string> = {
  interviewer: 'Interviewer',
  spec: 'Spec writer',
  builder: 'Builder',
  reviewer_spec: 'Spec reviewer',
  reviewer_correctness: 'Code reviewer',
  chooser: 'Approval chooser',
  learner: 'Learner',
  onboarder: 'Onboarder'
};

export const roleLabel = (role: string) => ROLE_LABELS[role as AgentRole] ?? role;

/** Every agent role's name, for the board surfaces that show a role without a run. */
export const roleLabels = (): Readonly<Record<AgentRole, string>> => ROLE_LABELS;

const article = (word: string) => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);

/**
 * A requirement adds nothing to read when one it is outranked by is pending too, since that
 * approval meets both: the maintainer floor folds into an owner requirement.
 */
export const readable = (pending: readonly Requirement[]) =>
  pending.filter((requirement) => !pending.some((other) => outranks(other, requirement)));

export const describeRequirement = (requirement: Requirement): string =>
  'role' in requirement
    ? article(requirement.role)
    : 'domain' in requirement
      ? article(`${requirement.domain} approver`)
      : 'the requester';

/** A member's name, or what they read as once they left. */
export const nameOf = (names: ReadonlyMap<string, string>, memberId: string): string =>
  names.get(memberId) ?? FORMER_MEMBER;

/** Who a question is asked of, in words: the member by name, a role, a domain's holders, or several. */
export const askedOfLabel = (
  askedOf: Blocked['askedOf'],
  names: ReadonlyMap<string, string>
): string => {
  if ('anyOf' in askedOf)
    return askedOf.anyOf.map((target) => askedOfLabel(target, names)).join(' and ');
  if ('memberId' in askedOf) return names.get(askedOf.memberId) ?? 'a member';
  if ('domain' in askedOf) return `whoever holds ${askedOf.domain}`;
  return article(askedOf.role);
};
