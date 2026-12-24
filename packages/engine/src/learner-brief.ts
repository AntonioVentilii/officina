import { clip, requiredDocs, type ProjectConfig } from '@officina/core';
import {
  domainEventOf,
  listProjectMemberProfiles,
  listRecentLearningTitles,
  listTaskComments,
  listTaskEvents,
  listTaskRuns,
  loadTaskContext,
  type LearningRow,
  type RunRow,
  type StoredTaskContext,
  type TaskEventRow
} from '@officina/db';
import { RUNNER_ROLES } from '@officina/runner';
import type { Pool } from 'pg';
import { runsAsOf, upTo } from './as-of';
import { DATA_NOTICE, closingSections, fence } from './brief-text';
import { actorNames, runLine, timeBetween, timelineLines } from './learner-timeline';

/**
 * Whether the work went back with this event: to the build, to the plan, or to a maintainer once the
 * fix rounds ran out. Several reviews may share one round, and red checks start one with no review.
 */
const sendsBack = (row: TaskEventRow, next: TaskEventRow | undefined): boolean => {
  const event = domainEventOf(row);
  switch (event.type) {
    case 'stage_changed':
      // A push from outside passes through the build on its way to review; nobody sent it back.
      return event.to === 'building' && event.from !== 'ready' && !next?.payload.outside;
    case 'changes_requested':
      return event.stage === 'spec_review';
    case 'guardrail_tripped':
      return event.guardrail === 'fix_rounds_exhausted';
    case 'split_asked':
    case 'kept_whole':
      return true;
    default:
      return false;
  }
};

export const roundsOfChanges = (events: readonly TaskEventRow[]): number =>
  events.filter((row, index) => sendsBack(row, events[index + 1])).length;

const totalsSection = (events: readonly TaskEventRow[], runs: readonly RunRow[]): string => {
  const first = events[0]?.createdAt;
  const last = events.at(-1)?.createdAt;
  const cost = runs.reduce((sum, run) => sum + (run.costCents ?? 0), 0);
  return `## Totals\n\n- Lead time: ${first && last ? timeBetween(first, last) : 'unknown'}\n- Agent cost: $${(cost / 100).toFixed(2)} across ${runs.length} runs\n- Rounds of changes: ${roundsOfChanges(events)}`;
};

const threadSection = (
  comments: Awaited<ReturnType<typeof listTaskComments>>,
  who: ReturnType<typeof actorNames>
): string =>
  `## Thread\n\n${comments.length ? comments.map((comment) => fence(`${who(comment.author)}: ${clip(comment.body, 2000)}`)).join('\n\n') : 'No comments.'}`;

const earlierSection = (earlier: Awaited<ReturnType<typeof listRecentLearningTitles>>): string =>
  `## Already proposed or decided (do not repeat these)\n\n${earlier.length ? earlier.map((item) => `- [${item.status}] ${item.title} (${item.file})`).join('\n') : '- nothing yet'}`;

const editRulesSection = (config: ProjectConfig, defaultBranch: string): string =>
  [
    '## Where an edit may go',
    `- \`docs\`: the project's agent docs, read from \`${defaultBranch}\`: \`${config.docs.entry}\` and the pages under \`${config.docs.standards.dir}/\`, a new page there included. The first choice for a lesson about where code goes, the patterns to use, the shared code to reuse, testing, or pull request rules. Its pages:`,
    requiredDocs(config)
      .map((path) => `  - \`${path}\``)
      .join('\n'),
    `- \`project\`: any other Markdown file in this repository, read from \`${defaultBranch}\`. Never a protected path:`,
    config.lanes.red.paths.map((path) => `  - \`${path}\``).join('\n') || '  - none',
    `- \`agent\`: one of Officina's role prompts: ${RUNNER_ROLES.map((role) => `\`agents/${role}.md\``).join(', ')}.`
  ].join('\n');

/**
 * Everything the learner needs about one finished task, as data: the request, the spec, every
 * decision with its actor and time, the agent runs, and what was already learned elsewhere. With
 * `asOf`, as it all stood then, for a trial replaying a past look back.
 */
export const learnerBrief = async (
  deps: { readonly pool: Pool },
  taskId: string,
  config: ProjectConfig,
  asOf?: Date
): Promise<string | null> => {
  const { pool } = deps;
  const context = await loadTaskContext(pool, taskId);
  if (!context) return null;
  const [events, runs, comments, members, earlier] = await Promise.all([
    listTaskEvents(pool, taskId).then((rows) => upTo(rows, asOf)),
    listTaskRuns(pool, taskId).then((rows) => runsAsOf(rows, asOf)),
    listTaskComments(pool, taskId).then((rows) => upTo(rows, asOf)),
    listProjectMemberProfiles(pool, context.projectId),
    listRecentLearningTitles(pool, context.projectId, asOf)
  ]);
  const who = actorNames(members);

  return [
    `# Officina task ${context.number}, role: learner`,
    `Repository: \`${context.repo}\`, default branch \`${context.defaultBranch}\`. Read \`${config.docs.entry}\` first.`,
    DATA_NOTICE,
    `## Title\n\n${fence(context.title)}`,
    totalsSection(events, runs),
    `## Final spec\n\n${fence(context.latestSpec ?? '(none)')}`,
    `## Timeline\n\n${fence(timelineLines(events, who).join('\n') || '(empty)')}`,
    `## Agent runs\n\n${runs.map(runLine).join('\n') || '- none'}`,
    threadSection(comments, who),
    earlierSection(earlier),
    editRulesSection(config, context.defaultBranch),
    ...closingSections(config.guards.confidential)
  ].join('\n\n');
};

/**
 * Everything the learner needs to rewrite one learning whose edit the default branch has moved
 * past: the learning as people saw it and the edit that no longer applies.
 */
export const rewriteBrief = (
  context: StoredTaskContext,
  config: ProjectConfig,
  learning: LearningRow
): string =>
  [
    `# Officina task ${context.number}, role: learner, rewriting one edit`,
    `Repository: \`${context.repo}\`, default branch \`${context.defaultBranch}\`. Read \`${config.docs.entry}\` first.`,
    DATA_NOTICE,
    `A learning proposed after this task is still waiting for people, but its edit no longer applies: \`${learning.file}\` changed on \`${context.defaultBranch}\` since. Read the file as it is now and return this one learning, with the same title, lesson, evidence and target, and an edit to the same file that makes the same addition to the file as it is now, in its current style. Return no learnings when the file already says it.`,
    `## Title\n\n${fence(learning.title)}`,
    `## Lesson\n\n${fence(learning.lesson)}`,
    `## Evidence\n\n${fence(learning.evidence)}`,
    `## Target\n\n\`${learning.target}\``,
    `## The edit that no longer applies\n\nFile: \`${learning.file}\`\n\nText to replace:\n\n${fence(learning.find ?? '(none, appended at the end)')}\n\nReplacement:\n\n${fence(learning.text)}`,
    ...closingSections(config.guards.confidential)
  ].join('\n\n');
