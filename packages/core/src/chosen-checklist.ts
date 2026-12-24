import { z } from 'zod';

/**
 * What a chooser's stored result holds for people. Looser than the contract it was accepted by, which
 * limits sizes: a result stored before a limit changed is still shown.
 */
const chosenChecklistSchema = z.object({
  userVisible: z.boolean(),
  checklist: z.array(z.string()).default([]),
  beforeAfter: z
    .array(z.object({ key: z.string(), locale: z.string(), before: z.string(), after: z.string() }))
    .default([])
});

export type ChosenChecklist = z.infer<typeof chosenChecklistSchema>;

/** The checklist in a chooser's stored result; `null` when it holds none to read. */
export const chosenChecklistIn = (result: unknown): ChosenChecklist | null =>
  chosenChecklistSchema.safeParse(result).data ?? null;
