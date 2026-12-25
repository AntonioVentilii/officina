import {
  buildWait,
  gateSubject,
  isGate,
  decide,
  parseProjectConfig,
  type Actor,
  type Command,
  type DecideContext,
  type DecisionError,
  type DomainEvent,
  type Task
} from '@officina/core';
import type { Pool, PoolClient } from 'pg';
import { openOnboardingTask } from './new-tasks';
import { markRunsPaused } from './run-recovery';
import { insertEvent } from './task-history';
import { buildLinksOf } from './task-links';
import { json, toStored, type StoredTask, type TaskRow } from './task-row';
import { listApprovedSubjects, listProjectMembers, proposalsFor } from './tasks';
import { inTransaction } from './transactions';

export type StoreError = DecisionError | 'not_found' | 'conflict' | 'invalid_config';

export type { StoredTask } from './task-row';

export type ApplyResult =
  | (StoredTask & { readonly ok: true; readonly events: readonly DomainEvent[] })
  | { readonly ok: false; readonly error: StoreError };

/** Renames a task; the interviewer names it when the request is complete. */
export const setTaskTitle = async (client: PoolClient, taskId: string, title: string) => {
  await client.query('update tasks set title = $2 where id = $1', [taskId, title]);
};

export const loadTask = async (pool: Pool, taskId: string): Promise<StoredTask | null> => {
  const { rows } = await pool.query<TaskRow>('select * from tasks where id = $1', [taskId]);
  return rows[0] ? toStored(rows[0]) : null;
};

/**
 * Applies one command atomically: the task row is locked, the decision is made on current state,
 * and the new state plus every event lands in the same transaction or not at all.
 * `expectedVersion` lets a client that acted on a stale view get `conflict` instead of a surprise.
 */
export interface ApplyInput {
  readonly taskId: string;
  readonly command: Command;
  readonly actor: Actor;
  readonly expectedVersion?: number;
  /**
   * Checked against the locked, current task, inside the transaction. Agent results use it to
   * require the state the agent actually worked on (same stage, same head commit, its own run still
   * in progress), so a stale result is never applied.
   */
  readonly guard?: (task: Task, client: PoolClient) => boolean | Promise<boolean>;
  /** Runs inside the same transaction after the new state is written, e.g. to store a spec version. */
  readonly onApplied?: (client: PoolClient, task: Task) => Promise<void>;
}

/**
 * What only a command that may start a build reads: whether onboarding holds the project's builds,
 * and what the task waits for.
 */
const buildFacts = async (
  client: PoolClient,
  row: TaskRow,
  command: Command
): Promise<Pick<DecideContext, 'onboardingOpen' | 'buildWait'>> => {
  // Only a dispatch reads the onboarding gate; the share lock waits for an onboarding task
  // being opened, so the gate it reads is the one in force when the build starts.
  let onboardingOpen = false;
  if (command.type === 'dispatch') {
    await client.query('select id from projects where id = $1 for share', [row.project_id]);
    onboardingOpen = (await openOnboardingTask(client, row.project_id)) !== null;
  }
  // A build starts only once the task waits for nothing. Siblings take their parent's row lock in
  // turn, so two never both pass the check of shared files; locks go task, project, then parent.
  const startsBuild =
    (command.type === 'dispatch' || command.type === 'claim') && row.stage === 'ready';
  if (!startsBuild) return { onboardingOpen };
  if (row.parent_id)
    await client.query('select id from tasks where id = $1 for update', [row.parent_id]);
  return { onboardingOpen, buildWait: buildWait(await buildLinksOf(client, row.id)) };
};

/** Writes the task as decided and returns its new version. */
const writeTask = async (client: PoolClient, task: Task): Promise<number> => {
  const { rows } = await client.query<{ version: number }>(
    `update tasks set stage = $2, lane = $3, spec_version = $4, head_sha = $5, user_visible = $6,
         assignee = $7, blocked = $8, paused = $9, fix_rounds = $10, reviews = $11, approval_plans = $12,
         guards = $13, diff_allowance = $14, merged_early = $15, split_proposed = $16,
         forced_model = $17,
         version = version + 1, updated_at = now()
       where id = $1 returning version`,
    [
      task.id,
      task.stage,
      task.lane,
      task.specVersion,
      task.headSha,
      task.userVisible,
      json(task.assignee),
      json(task.blocked),
      task.paused,
      task.fixRounds,
      json(task.reviews),
      json(task.approvalPlans),
      task.guards,
      json(task.diffAllowance),
      json(task.mergedEarly),
      task.splitProposed,
      task.forcedModel
    ]
  );
  return rows[0]!.version;
};

/** Records what was decided: each event, and the approvals and the paused runs they imply. */
const recordEvents = async (
  client: PoolClient,
  { actor }: ApplyInput,
  before: Task,
  events: readonly DomainEvent[]
) => {
  for (const event of events) {
    await insertEvent(client, before.id, actor, event);
    if (event.type === 'paused') await markRunsPaused(client, before.id);
    if (event.type === 'approval_recorded') {
      await client.query(
        // Given again once nobody else is missing, it passes the gate but is still one approval; given
        // again after a request for changes, it is a new one.
        `insert into approvals (task_id, member_id, gate, subject, decision)
           select $1, $2, $3, $4, 'approve' where 'approve' is distinct from (
             select decision from approvals
             where task_id = $1 and member_id = $2 and gate = $3 and subject = $4
             order by created_at desc, decision desc limit 1)`,
        [before.id, event.memberId, event.gate, event.subject]
      );
    }
    if (event.type === 'changes_requested' && actor.kind === 'member' && isGate(event.stage)) {
      await client.query(
        `insert into approvals (task_id, member_id, gate, subject, decision, note)
           values ($1, $2, $3, $4, 'changes', $5)`,
        [before.id, actor.memberId, event.stage, gateSubject(before, event.stage), event.note]
      );
    }
  }
};

/** `applyCommand` inside the caller's transaction, so the command lands with the caller's writes. */
export const applyCommandIn = async (
  client: PoolClient,
  input: ApplyInput
): Promise<ApplyResult> => {
  const { rows } = await client.query<TaskRow & { config: unknown }>(
    `select t.*, p.config from tasks t join projects p on p.id = t.project_id
       where t.id = $1 for update of t`,
    [input.taskId]
  );
  const row = rows[0];
  if (!row) return { ok: false, error: 'not_found' };
  if (input.expectedVersion !== undefined && row.version !== input.expectedVersion) {
    return { ok: false, error: 'conflict' };
  }
  const parsedConfig = parseProjectConfig(row.config);
  if (!parsedConfig.ok) return { ok: false, error: 'invalid_config' };

  const members = await listProjectMembers(client, row.project_id);
  const approvals = await listApprovedSubjects(client, input.taskId);
  const proposals = await proposalsFor(client, input.command, toStored(row).task, approvals);

  const before = toStored(row).task;
  if (input.guard && !(await input.guard(before, client))) return { ok: false, error: 'conflict' };
  const decision = decide(before, input.command, input.actor, {
    config: parsedConfig.config,
    members,
    approvals,
    proposals,
    ...(await buildFacts(client, row, input.command))
  });
  if (!decision.ok) return decision;

  const task = decision.task;
  const version = await writeTask(client, task);
  await recordEvents(client, input, before, decision.events);
  await input.onApplied?.(client, task);
  return { ok: true, task, version, events: decision.events };
};

export const applyCommand = (pool: Pool, input: ApplyInput): Promise<ApplyResult> =>
  inTransaction(pool, (client) => applyCommandIn(client, input));
