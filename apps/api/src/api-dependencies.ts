import type { HandInPort } from '@officina/engine';
import type { Pool } from 'pg';
import type { GitHubAccounts } from './github-accounts';
import type { LearningGitHub } from './learning-pull-request';
import type { RealtimeHub } from './realtime';

/** What `main.ts` wires into the board's API, and each group of its routes reads. */
export interface BoardApiDependencies {
  readonly pool: Pool;
  readonly publicUrl: string;
  readonly consoleWorkspace?: string | undefined;
  readonly realtime?: RealtimeHub | undefined;
  /** Opens the pull requests of accepted learnings. */
  readonly github?: LearningGitHub | undefined;
  /** Reads a developer's handed-in push and opens its pull request. */
  readonly builds?: HandInPort | undefined;
  /** Linking members' GitHub accounts and signing in with GitHub; off when the app has no client secret. */
  readonly githubLogin?:
    | { readonly accounts: GitHubAccounts; readonly authorizeUrl: (state: string) => string }
    | undefined;
  /** How often an open stream pings and checks its session again; tests shorten it. */
  readonly heartbeatMs?: number | undefined;
}
