import { humanBuildReason, readsTask, type Actor, type ProjectConfig } from '@officina/core';
import type { BoardTaskRow } from '@officina/db';
import type { BoardViewer } from './viewer';

export const CONFIDENTIAL =
  "Confidential: only members who may see the project's confidential content can read this.";

/** Why a person must build the task, if one must, in words only a viewer who reads the task sees. */
export const buildReasonFor = (
  config: ProjectConfig | null,
  row: BoardTaskRow,
  viewer: Pick<BoardViewer, 'role' | 'domains'>
): string | null => {
  const reason = config && humanBuildReason(config, row);
  return reason && !readsTask(viewer, row) ? CONFIDENTIAL : reason;
};

/** Free text a timeline event may carry, dropped for viewers who may not read the task. */
const EVENT_TEXT = ['note', 'answer', 'reason', 'blocked'];

/**
 * What a viewer reads of a confidential task they may not see: their own words, and that the
 * rest is confidential. Everyone else reads everything.
 */
export const confidentialView = (row: BoardTaskRow, viewer: BoardViewer) => {
  const reads = readsTask(viewer, row);
  const own = (author: Actor | undefined) =>
    author?.kind === 'member' && author.memberId === viewer.memberId;
  return {
    text: (body: string, author?: Actor) => (reads || own(author) ? body : CONFIDENTIAL),
    value: <T>(value: T): T | null => (reads ? value : null),
    payload: (payload: Record<string, unknown>) =>
      reads
        ? payload
        : Object.fromEntries(Object.entries(payload).filter(([key]) => !EVENT_TEXT.includes(key)))
  };
};

/** What `confidentialView` lets one viewer read of one task. */
export type ConfidentialView = ReturnType<typeof confidentialView>;
