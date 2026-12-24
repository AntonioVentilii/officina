import type { AdoptPort, GitHubPort, HandInPort, OnBehalf } from '../src';

/** Where the task links of a test point. */
export const PUBLIC_URL = 'https://officina.example';

/** Every GitHub call the engine makes, through any of its ports. */
type EngineGitHub = GitHubPort & AdoptPort & HandInPort;

const unexpected = (method: string) => async (): Promise<never> => {
  throw new Error(`unexpected GitHub call in this test: ${method}`);
};

/**
 * A GitHub port where only the calls a test gives answer, typed against the real client; any other
 * call fails the test, so a fake never has to be cast to the port it stands in for.
 */
export const gitHubWith = (calls: Partial<EngineGitHub>): EngineGitHub => ({
  installationToken: unexpected('installationToken'),
  runToken: unexpected('runToken'),
  revokeToken: unexpected('revokeToken'),
  openPullRequest: unexpected('openPullRequest'),
  refSnapshot: unexpected('refSnapshot'),
  refActivity: unexpected('refActivity'),
  appBotLogin: unexpected('appBotLogin'),
  isPullRequestMerge: unexpected('isPullRequestMerge'),
  isOnBranch: unexpected('isOnBranch'),
  readFile: unexpected('readFile'),
  updateFile: unexpected('updateFile'),
  pushFacts: unexpected('pushFacts'),
  commitChanges: unexpected('commitChanges'),
  commentOnIssue: unexpected('commentOnIssue'),
  editComment: unexpected('editComment'),
  mergeWhenReady: unexpected('mergeWhenReady'),
  cancelAutoMerge: unexpected('cancelAutoMerge'),
  pullRequest: unexpected('pullRequest'),
  resolveReviewThreads: unexpected('resolveReviewThreads'),
  replyToReviewThreads: unexpected('replyToReviewThreads'),
  failedChecks: unexpected('failedChecks'),
  changeOf: unexpected('changeOf'),
  ...calls
});

/**
 * A member's own GitHub account. A call the test does not give answers as for a pull request open at
 * `abc` with no review on it, where GitHub takes whatever the member does.
 */
export const onBehalfWith = (
  asUser: Partial<OnBehalf['asUser']> = {},
  tokenFor: OnBehalf['tokenFor'] = async () => ({ token: 't', login: 'antonio', userId: 1 })
): OnBehalf => ({
  publicUrl: PUBLIC_URL,
  tokenFor,
  asUser: {
    pullRequest: async () => ({
      node_id: 'PR',
      state: 'open',
      merged: false,
      head: { sha: 'abc' }
    }),
    reviews: async () => [],
    approve: async () => ({}),
    mergeWhenReady: async () => 'auto_merge',
    requestCopilotReview: async () => 'requested',
    ...asUser
  }
});
