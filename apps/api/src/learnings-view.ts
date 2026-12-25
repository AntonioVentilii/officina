import { can, readsTask } from '@officina/core';
import { listLearnings, memberNames, type BoardTaskRow, type LearningRow } from '@officina/db';
import type { Pool } from 'pg';
import { seesTechnical, type BoardViewer, type TaskViewer } from './viewer';

/**
 * The pull requests of the task's learnings, for those who see learnings (`see_runs`) and read the
 * task; everyone else sees none, as they see no learnings.
 */
export const learningPullRequestsFor = (row: BoardTaskRow, viewer: TaskViewer) =>
  seesTechnical(viewer) && readsTask(viewer, row) ? row.learningPullRequests : [];

/**
 * The decision under way on a learning, while its claim is live: which one, who made it (null for a
 * claim from before claims named anyone), whether it is the viewer, and since when. Every board that
 * shows the learning shows it at work, so nobody decides it twice.
 */
const decidingView = (row: LearningRow, viewer: BoardViewer, names: ReadonlyMap<string, string>) =>
  row.decidingSince
    ? {
        decision: row.decidingFor,
        by: row.decidingBy ? (names.get(row.decidingBy) ?? 'a former member') : null,
        you: row.decidingBy === viewer.memberId,
        since: row.decidingSince
      }
    : null;

/** Learnings of the project, newest first, with who decided them. */
export const learningsView = async (pool: Pool, viewer: BoardViewer) => {
  const [rows, names] = await Promise.all([
    listLearnings(pool, viewer.projectId),
    memberNames(pool, viewer.workspaceId)
  ]);
  const canDecide = can(viewer, 'decide_learnings');
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    lesson: row.lesson,
    evidence: row.evidence,
    target: row.target,
    file: row.file,
    find: row.find,
    text: row.text,
    status: row.status,
    taskNumber: row.taskNumber,
    taskTitle: row.taskTitle,
    decidedBy: row.decidedBy ? (names.get(row.decidedBy) ?? 'a former member') : null,
    decidedAt: row.decidedAt,
    decisionNote: row.decisionNote,
    prNumber: row.prNumber,
    prUrl: row.prUrl,
    prState: row.prState,
    rewrite: row.rewrite,
    rewrittenAt: row.rewrittenAt,
    duplicateOf: row.duplicateOf,
    createdAt: row.createdAt,
    canDecide: canDecide && row.status === 'proposed',
    deciding: decidingView(row, viewer, names)
  }));
};
