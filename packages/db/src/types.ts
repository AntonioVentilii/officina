import type { Task } from '@officina/core';
import type { Pool, PoolClient } from 'pg';

/** Where a query runs: the pool, or the client of the transaction it must land in. */
export type Queryable = Pool | PoolClient;

export interface StoredTaskContext {
  readonly task: Task;
  readonly version: number;
  readonly number: number;
  readonly title: string;
  readonly projectId: string;
  readonly repo: string;
  readonly installationId: number | null;
  readonly defaultBranch: string;
  readonly environmentId: string | null;
  readonly rawConfig: unknown;
  readonly pullRequest: number | null;
  readonly issue: number | null;
  readonly latestSpec: string | null;
}
