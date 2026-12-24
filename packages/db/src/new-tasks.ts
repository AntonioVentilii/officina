import {
  ENGINE,
  TERMINAL_STAGES,
  computeLane,
  memberActor,
  type Blocked,
  type ConnectedApp,
  type DomainEvent,
  type Guard,
  type ProjectConfig
} from '@officina/core';
import type { Pool, PoolClient } from 'pg';
import { appendTaskEvent, insertEvent, saveSpecVersion } from './task-history';
import { json, toStored, type StoredTask, type TaskRow } from './task-row';
import { addComment } from './tasks';
import { inTransaction } from './transactions';

/** The project's next task number; the caller holds the project's row lock, which serializes it. */
const nextTaskNumber = async (client: PoolClient, projectId: string): Promise<number> =>
  (
    await client.query<{ number: number }>(
      'select coalesce(max(number), 0) + 1 as number from tasks where project_id = $1',
      [projectId]
    )
  ).rows[0]!.number;

interface NewTask {
  readonly projectId: string;
  readonly title: string;
  readonly requesterId: string;
  /** The connected app the requester opened it through, absent from the board or the CLI. */
  readonly via?: ConnectedApp | undefined;
  /** The requester's own words, recorded as the thread's first comment with the task. */
  readonly request?: string;
  /** What the request's words touch that no agent may handle alone (`guardsInRequest`). */
  readonly guards?: readonly Guard[];
  /** A question the task is born held on, so nothing moves it before someone answers. */
  readonly hold?: Blocked;
  /** `speccing` for a sub-task of an approved split, which people accepted with the split. */
  readonly stage?: 'speccing';
}

/**
 * Opens a task inside the caller's transaction, so what follows lands with it: at `request`, or
 * where `stage` says.
 */
export const insertTask = async (
  client: PoolClient,
  input: NewTask
): Promise<StoredTask & { readonly number: number }> => {
  // Locking the project serializes task numbering per project.
  await client.query('select id from projects where id = $1 for update', [input.projectId]);
  const { rows } = await client.query<TaskRow & { number: number }>(
    `insert into tasks (project_id, number, title, requester_id, stage, guards, blocked)
     values ($1, $2, $3, $4, $7, $5, $6)
     returning *`,
    [
      input.projectId,
      await nextTaskNumber(client, input.projectId),
      input.title,
      input.requesterId,
      input.guards ?? [],
      json(input.hold ?? null),
      input.stage ?? 'request'
    ]
  );
  const row = rows[0]!;
  const requester = memberActor(input.requesterId, input.via);
  await appendTaskEvent(client, {
    taskId: row.id,
    actor: requester,
    type: 'created',
    payload: { title: input.title }
  });
  if (input.stage) {
    await insertEvent(client, row.id, ENGINE, {
      type: 'stage_changed',
      from: 'request',
      to: input.stage
    });
  }
  if (input.hold) {
    await insertEvent(client, row.id, ENGINE, { type: 'blocked', blocked: input.hold });
  }
  if (input.request !== undefined) {
    await addComment(client, row.id, requester, input.request);
  }
  return { ...toStored(row), number: row.number };
};

/** `insertTask` in a transaction of its own. */
export const createTask = (pool: Pool, input: NewTask): Promise<StoredTask> =>
  inTransaction(pool, (client) => insertTask(client, input));

/** The project's onboarding task while it is open: no other build is dispatched until it is done. */
export const openOnboardingTask = async (
  db: Pool | PoolClient,
  projectId: string
): Promise<{ id: string; number: number } | null> =>
  (
    await db.query<{ id: string; number: number }>(
      `select id, number from tasks
       where project_id = $1 and kind = 'onboarding' and stage <> all($2)
       order by number limit 1`,
      [projectId, [...TERMINAL_STAGES]]
    )
  ).rows[0] ?? null;

export interface NewOnboardingTask {
  readonly projectId: string;
  readonly requesterId: string;
  readonly title: string;
  readonly spec: string;
  readonly paths: readonly string[];
  readonly config: ProjectConfig;
}

/**
 * Opens the task that writes a project's agent docs, unless one is already open, inside the
 * caller's transaction, so registering a project and gating it are one change. People approve its
 * spec like any other, so it starts at spec review with the engine's spec as version 1.
 */
export const insertOnboardingTask = async (
  client: PoolClient,
  input: NewOnboardingTask
): Promise<{ created: boolean; id: string; number: number }> => {
  // Locking the project serializes task numbering, keeps a single open onboarding task, and
  // waits for any dispatch reading the gate under its share lock.
  await client.query('select id from projects where id = $1 for update', [input.projectId]);
  const open = await openOnboardingTask(client, input.projectId);
  if (open) return { created: false, ...open };
  const lane = computeLane(input.paths, input.config.laneMatcher);
  const { rows } = await client.query<{ id: string; number: number }>(
    `insert into tasks (project_id, number, title, requester_id, kind, stage, lane, spec_version)
       values ($1, $2, $3, $4, 'onboarding', 'spec_review', $5, 1)
       returning id, number`,
    [
      input.projectId,
      await nextTaskNumber(client, input.projectId),
      input.title,
      input.requesterId,
      lane
    ]
  );
  const row = rows[0]!;
  await appendTaskEvent(client, {
    taskId: row.id,
    actor: ENGINE,
    type: 'created',
    payload: { title: input.title, kind: 'onboarding' }
  });
  await saveSpecVersion(client, {
    taskId: row.id,
    version: 1,
    body: input.spec,
    createdBy: ENGINE
  });
  const events: DomainEvent[] = [
    { type: 'spec_versioned', version: 1 },
    { type: 'lane_changed', from: null, to: lane },
    { type: 'stage_changed', from: 'request', to: 'spec_review' }
  ];
  for (const event of events) await insertEvent(client, row.id, ENGINE, event);
  return { created: true, id: row.id, number: row.number };
};

/** `insertOnboardingTask` in a transaction of its own. */
export const createOnboardingTask = (
  pool: Pool,
  input: NewOnboardingTask
): Promise<{ created: boolean; id: string; number: number }> =>
  inTransaction(pool, (client) => insertOnboardingTask(client, input));
