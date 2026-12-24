import type { Sentences } from '#lib/event-sentences.ts';

/** The timeline's sentence for a waiting question an owner handed to one member. */
export const QUESTION_SENTENCES: Sentences = {
  question_handed: (payload) =>
    typeof payload.memberName === 'string'
      ? `handed the question to ${payload.memberName}`
      : 'handed the question to another member'
};
