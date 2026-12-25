import {
  can,
  CHECK_CHANNEL_LABELS,
  CHECK_OUTCOME_LABELS,
  CHECK_OUTCOMES,
  checklistHead,
  latestChecks,
  type Member,
  type Task
} from '@officina/core';
import { listChecks } from '@officina/db';
import type { Pool } from 'pg';

/** What the checklist's latest result, as the approval chooser wrote it, holds for people. */
export interface ChosenChecklist {
  readonly checklist: string[];
  readonly beforeAfter?: { key: string; locale: string; before: string; after: string }[];
  readonly userVisible: boolean;
}

/** The head a result is checked at, while the task waits for that check; `null` otherwise. */
export const headToCheck = (
  task: Pick<Task, 'stage' | 'headSha' | 'approvalPlans'>
): string | null =>
  task.stage === 'verifying' && checklistHead(task) === task.headSha ? task.headSha : null;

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
    canCheck: headToCheck(input.task) !== null && can(input.viewer, 'verify_result')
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
  const latest = latestChecks(view.checks, view.checklist.length);
  const lines = [heading];
  view.checklist.forEach((item, index) => {
    const check = latest[index];
    const state = check
      ? `${check.outcomeLabel}, ${check.by}${check.evidence ? `: ${check.evidence}` : ''}`
      : 'not checked';
    lines.push(`${index + 1}. ${item} [${state}]`);
  });
  for (const row of view.beforeAfter ?? [])
    lines.push(`- ${row.key} (${row.locale}): "${row.before}" becomes "${row.after}"`);
  return lines;
};
