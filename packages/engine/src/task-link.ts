import { taskUrl } from '@officina/core';

/**
 * A markdown link to a task. A bare `#N` would link the repository's issue or pull request N.
 */
export const taskLink = (publicUrl: string, projectId: string, taskNumber: number) =>
  `[Officina task ${taskNumber}](${taskUrl(publicUrl, projectId, taskNumber)})`;
