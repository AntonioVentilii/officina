import { createGitHubClient } from '@officina/github';
import { anthropicAuthFrom } from '@officina/runner';
import { createAgentsPort } from './engine';
import { SetupError } from './setup';

/** What the CLI's commands build from the environment they run in: settings and outside clients. */
export const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new SetupError(`${name} is not set`);
  return value;
};

export const agentsPort = () => {
  const auth = anthropicAuthFrom(process.env);
  if (!auth) {
    throw new SetupError(
      'set ANTHROPIC_FEDERATION_RULE_ID, ANTHROPIC_ORGANIZATION_ID and ANTHROPIC_SERVICE_ACCOUNT_ID (or ANTHROPIC_API_KEY)'
    );
  }
  return createAgentsPort(auth);
};

/** The GitHub App's client, for the commands that read or write GitHub. */
export const githubClient = () =>
  createGitHubClient({
    appId: required('GITHUB_APP_ID'),
    privateKeyPem: required('GITHUB_APP_PRIVATE_KEY')
  });
