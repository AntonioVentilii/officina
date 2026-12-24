import {
  can,
  CHECK_CHANNEL_LABELS,
  CHECK_OUTCOME_LABELS,
  CHECK_OUTCOMES,
  checklistHead,
  type Member,
  type Task
} from '@officina/core';
import { latestChooserResult, listChecks } from '@officina/db';
import type { Pool } from 'pg';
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

type ChosenChecklist = z.infer<typeof chosenChecklistSchema>;

/** The checklist of the task's latest chooser result; `null` when it has none to read. */
export const chosenChecklist = async (
  pool: Pool,
  taskId: string
): Promise<ChosenChecklist | null> =>
  chosenChecklistSchema.safeParse(await latestChooserResult(pool, taskId)).data ?? null;

/**
 * The verification checklist as a task page shows it: the chooser's items, every check recorded
 * for the head it was written for (oldest first; the last per item is where it stands), the
 * outcomes a check may have in words, and whether this viewer may record one now.
 */
export const checklistView = async (
  pool: Pool,
  input: {
    readonly taskId: string;
    readonly task: Pick<Task, 'stage' | 'headSha' | 'approvalPlans'>;
    readonly viewer: Member;
    readonly chosen: ChosenChecklist | null;
  }
) => {
  if (!input.chosen) return null;
  const headSha = checklistHead(input.task);
  const checks = headSha ? await listChecks(pool, input.taskId, headSha) : [];
  return {
    ...input.chosen,
    headSha,
    checks: checks.map((check) => ({
      item: check.item,
      outcome: check.outcome,
      outcomeLabel: CHECK_OUTCOME_LABELS[check.outcome],
      by: `${check.name} ${CHECK_CHANNEL_LABELS[check.channel]}`,
      evidence: check.evidence,
      at: check.at
    })),
    outcomes: CHECK_OUTCOMES.map((value) => ({ value, label: CHECK_OUTCOME_LABELS[value] })),
    canCheck:
      input.task.stage === 'verifying' &&
      headSha !== null &&
      headSha === input.task.headSha &&
      can(input.viewer, 'verify_result')
  };
};

/**
 * The checklist as plain text, for Claude to read to the person and for `task show`: each item by
 * its number, where its latest check stands, and the before/after rows, under `heading`.
 */
export const checklistLines = (
  view: NonNullable<Awaited<ReturnType<typeof checklistView>>>,
  heading: string
): string[] => {
  const latest = new Map(view.checks.map((check) => [check.item, check]));
  const lines = [heading];
  view.checklist.forEach((item, index) => {
    const check = latest.get(index);
    const state = check
      ? `${check.outcomeLabel}, ${check.by}${check.evidence ? `: ${check.evidence}` : ''}`
      : 'not checked';
    lines.push(`${index + 1}. ${item} [${state}]`);
  });
  for (const row of view.beforeAfter)
    lines.push(`- ${row.key} (${row.locale}): "${row.before}" becomes "${row.after}"`);
  return lines;
};
