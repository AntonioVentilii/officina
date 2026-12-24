import { createAccessCalls } from './access';
import { createAppAuth, type GitHubClientOptions } from './app-auth';
import { createChangeCalls } from './changes';
import { createCommentCalls } from './comments';
import { createContentCalls } from './contents';
import { createDeliveryCalls } from './delivery-log';
import { createPullRequestCalls } from './pulls';
import { createRefCalls } from './refs';
import { createReviewCalls } from './reviews';

/** Every call Officina makes to GitHub as the App. */
export const createGitHubClient = (options: GitHubClientOptions) => {
  const app = createAppAuth(options);
  const access = createAccessCalls(app);
  return {
    installationToken: app.installationToken,
    runToken: app.runToken,
    revokeToken: app.revokeToken,
    rateLimitedUntil: app.rateLimitedUntil,
    ...access,
    ...createDeliveryCalls(app),
    ...createRefCalls(app),
    ...createContentCalls(app),
    ...createChangeCalls(app),
    ...createPullRequestCalls(app),
    ...createCommentCalls(app, access.appBotLogin),
    ...createReviewCalls(app)
  };
};

export type GitHubClient = ReturnType<typeof createGitHubClient>;
