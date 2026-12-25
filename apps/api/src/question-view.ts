import {
  HANDOFF_NEEDS,
  can,
  isAskedOf,
  openParts,
  optionKey,
  seesQuestion,
  takesQuestion,
  type Blocked,
  type Member
} from '@officina/core';
import type { BoardTaskRow } from '@officina/db';
import { confidentialView } from './confidential';
import { askedOfLabel } from './labels';
import type { ProjectFacts } from './project-facts';
import { viewerMember, type BoardViewer } from './viewer';

const HIDDEN_QUESTION =
  'A question for someone else to answer; maintainers and owners can read it.';

/** The question as this member may read it: people who may not get only that one is open. */
export const questionFor = (member: Member, blocked: Blocked): string =>
  seesQuestion(member, blocked.askedOf) ? blocked.question : HIDDEN_QUESTION;

/** The options a question offers, by letter, to whoever may read the question itself. */
export const optionsFor = (member: Member, blocked: Blocked) =>
  seesQuestion(member, blocked.askedOf)
    ? (blocked.options ?? []).map((option, index) => ({ key: optionKey(index), ...option }))
    : [];

/** An option as plain text writes it, for the CLI and the Claude connector. */
export const optionText = (option: ReturnType<typeof optionsFor>[number]): string =>
  `(${option.key}) ${option.label}${option.detail ? `: ${option.detail}` : ''}`;

/** What a handoff to a person still needs, in words: the parts nobody has answered yet. */
export const handoffNeeds = (blocked: Blocked): string[] =>
  openParts(blocked).flatMap((part) => part.needs.map((need) => HANDOFF_NEEDS[need].label));

/** Who a handoff still waits on and for what, part by part: "Tim for a decision; an owner for an account". */
export const handoffWait = (blocked: Blocked, names: ReadonlyMap<string, string>): string =>
  openParts(blocked)
    .map(
      (part) =>
        `${askedOfLabel(part.askedOf, names)} for ${part.needs.map((need) => HANDOFF_NEEDS[need].label).join(', ')}`
    )
    .join('; ');

/** Whether the waiting question can be handed to the member: they can take it, and it is news to them. */
export const mayTake = (row: BoardTaskRow, blocked: Blocked, member: Member): boolean =>
  takesQuestion(member, row) && !isAskedOf(member, blocked.askedOf);

/**
 * Whom an owner may hand the waiting question to: every member who can take it (`mayTake`).
 * Empty for anyone who may not hand it.
 */
const handToView = (
  row: BoardTaskRow,
  blocked: Blocked,
  viewer: BoardViewer,
  facts: ProjectFacts
) =>
  can(viewerMember(viewer), 'hand_question') && !row.mergedEarly
    ? facts.members
        .filter((member) => mayTake(row, blocked, member))
        .map((member) => ({ id: member.id, name: facts.names.get(member.id) ?? 'a member' }))
    : [];

/** The open question as the task's page shows it, with its options and whom it can be handed to. */
export const blockedView = (
  row: BoardTaskRow,
  blocked: Blocked,
  viewer: BoardViewer,
  facts: ProjectFacts
) => {
  const member = viewerMember(viewer);
  const shown = confidentialView(row, viewer);
  return {
    question: shown.text(questionFor(member, blocked)),
    needs: handoffNeeds(blocked),
    options: shown.value(optionsFor(member, blocked)) ?? [],
    // An option picked from this question holds only for the version it was read at.
    version: row.version,
    askedOf: askedOfLabel(blocked.askedOf, facts.names),
    handTo: handToView(row, blocked, viewer, facts)
  };
};
