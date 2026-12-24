import { GitHubError, GitHubUnreachableError } from '@officina/github';
import { TaskCommandError } from './task-errors';

/** What GitHub did instead of answering, or `null` for a failure that is not GitHub's. */
const whatFailed = (error: unknown): string | null => {
  if (error instanceof GitHubError) return error.message;
  if (error instanceof GitHubUnreachableError) return 'it could not be reached';
  return error instanceof Error && error.name === 'TimeoutError' ? 'it took too long' : null;
};

/**
 * The error to throw when an action a person may simply repeat stops at a GitHub call: GitHub's
 * failure in words, with `next` saying where it leaves them; any other error as it is.
 */
export const gitHubFailure = (error: unknown, next: string): unknown => {
  const failed = whatFailed(error);
  return failed === null
    ? error
    : new TaskCommandError(`GitHub did not complete it (${failed}); ${next}`);
};
