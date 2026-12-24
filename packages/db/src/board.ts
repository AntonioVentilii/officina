import type { Actor, DomainEvent, ProposedSplit, RunTokens, Task } from '@officina/core';
import type { Pool, PoolClient } from 'pg';
import { autoMergeIsOn, sinceHandoff, wasAutoVerified } from './github';
import { HAND_IN_CLAIM_LIVE } from './hand-in-claims';
import { learningPullRequestsOf, type LearningPullRequest } from './learning-pull-requests';
import { RUN_IS_ACTIVE } from './run-status';

type Queryable = Pool | PoolClient;

export interface BoardTaskRow {
  readonly id: string;
  readonly kind: Task['kind'];
  readonly number: number;
  readonly title: string;
  readonly stage: Task['stage'];
  readonly lane: Task['lane'];
  readonly blocked: Task['blocked'];
  /** The row's version: every decision applied to the task bumps it. */
  readonly version: number;
  readonly paused: boolean;
  readonly userVisible: boolean;
  readonly assignee: Task['assignee'];
  readonly requesterId: string;
  readonly requesterName: string;
  readonly specVersion: number;
  readonly headSha: string | null;
  readonly fixRounds: number;
  readonly approvalPlans: Task['approvalPlans'];
  readonly guards: Task['guards'];
  readonly diffAllowance: Task['diffAllowance'];
  readonly mergedEarly: Task['mergedEarly'];
  readonly splitProposed: boolean;
  readonly forcedModel: Task['forcedModel'];
  readonly pullRequest: number | null;
  readonly costCents: number;
  readonly runningRoles: readonly string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly stageSince: Date;
  /** The latest way into merging skipped people's verification. */
  readonly autoVerified: boolean;
  /** GitHub may merge the pull request on its own, as the engine reads it (`handedToGitHub`). */
  readonly autoMergeOn: boolean;
  /** The pull request must not be merged: its branch holds commits nobody verified. */
  readonly mergeHeld: boolean;
  /** The pull requests opened for the task's learnings, which outlive its own merge. */
  readonly learningPullRequests: readonly LearningPullRequest[];
  /** Since when a build is being handed in, while its claim is live (`claimHandIn`). */
  readonly handingInSince: Date | null;
  /** Who is handing it in, while the claim is live. */
  readonly handingInBy: string | null;
}

/**
 * Whether the engine's latest word on the merge of a task `t` is to hold it: the branch then has
 * commits nobody verified.
 */
const mergeIsHeld = (task: string): string =>
  `coalesce((select mh.type = 'merge_held' from task_events mh where mh.task_id = ${task}
    and mh.type in ('awaiting_merge', 'merge_held') and mh.id > ${sinceHandoff(task)}
    order by mh.id desc limit 1), false)`;

const BOARD_COLUMNS = `
  t.id, t.kind, t.number, t.title, t.stage, t.lane, t.blocked, t.version, t.paused,
  t.user_visible as "userVisible", t.assignee, t.requester_id as "requesterId",
  m.display_name as "requesterName", t.spec_version as "specVersion", t.head_sha as "headSha",
  t.fix_rounds as "fixRounds", t.approval_plans as "approvalPlans", t.guards,
  t.diff_allowance as "diffAllowance", t.merged_early as "mergedEarly",
  t.split_proposed as "splitProposed", t.forced_model as "forcedModel",
  t.github_pr as "pullRequest",
  coalesce((select sum(r.list_cost_cents) from runs r where r.task_id = t.id), 0)::int as "costCents",
  coalesce(
    (select array_agg(distinct r.agent_role) from runs r
     where r.task_id = t.id and r.status ${RUN_IS_ACTIVE}),
    '{}'
  ) as "runningRoles",
  t.created_at as "createdAt", t.updated_at as "updatedAt",
  coalesce(
    (select max(e.created_at) from task_events e where e.task_id = t.id and e.type = 'stage_changed'),
    t.created_at
  ) as "stageSince",
  ${wasAutoVerified('t.id')} as "autoVerified",
  ${autoMergeIsOn('t.id')} as "autoMergeOn",
  ${mergeIsHeld('t.id')} as "mergeHeld",
  ${learningPullRequestsOf('t.id')} as "learningPullRequests",
  case when ${HAND_IN_CLAIM_LIVE} then t.hand_in_claimed_at end as "handingInSince",
  case when ${HAND_IN_CLAIM_LIVE} then t.hand_in_claimed_by end as "handingInBy"`;

export const listBoardTasks = async (db: Queryable, projectId: string): Promise<BoardTaskRow[]> =>
  (
    await db.query<BoardTaskRow>(
      `select ${BOARD_COLUMNS}
       from tasks t join members m on m.id = t.requester_id
       where t.project_id = $1
       order by t.priority desc, t.number desc`,
      [projectId]
    )
  ).rows;

export const loadBoardTask = async (
  db: Queryable,
  projectId: string,
  number: number
): Promise<BoardTaskRow | null> =>
  (
    await db.query<BoardTaskRow>(
      `select ${BOARD_COLUMNS}
       from tasks t join members m on m.id = t.requester_id
       where t.project_id = $1 and t.number = $2`,
      [projectId, number]
    )
  ).rows[0] ?? null;

export interface TaskEventRow {
  readonly id: string;
  readonly actor: Actor;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: Date;
}

/**
 * The domain event a row records, to narrow by its type: the store writes an event's type in its own
 * column and the rest as the payload (`insertEvent` in `task-history.ts`). Rows the engine writes
 * itself, such as GitHub mirroring or a hand-in, have types outside the union and match none of its
 * cases.
 * The column wins over a `type` key in the payload, so such a row never passes for another event.
 */
export const domainEventOf = (row: TaskEventRow): DomainEvent =>
  ({ ...row.payload, type: row.type }) as DomainEvent;

export const listTaskEvents = async (db: Queryable, taskId: string): Promise<TaskEventRow[]> =>
  (
    await db.query<TaskEventRow>(
      `select id::text, actor, type, payload, created_at as "createdAt"
       from task_events e where e.task_id = $1 order by e.id`,
      [taskId]
    )
  ).rows;

export interface CommentRow {
  readonly id: string;
  readonly author: Actor;
  readonly body: string;
  readonly createdAt: Date;
}

export const listTaskComments = async (db: Queryable, taskId: string): Promise<CommentRow[]> =>
  (
    await db.query<CommentRow>(
      `select id, author, body, created_at as "createdAt"
       from comments where task_id = $1 order by created_at, id`,
      [taskId]
    )
  ).rows;

export interface SpecVersionRow {
  readonly version: number;
  readonly body: string;
  /** The sub-tasks it proposes, when it is a proposed split rather than one spec. */
  readonly split: ProposedSplit | null;
  readonly createdBy: Actor;
  readonly createdAt: Date;
}

export const listSpecVersions = async (db: Queryable, taskId: string): Promise<SpecVersionRow[]> =>
  (
    await db.query<SpecVersionRow>(
      `select version, body, split, created_by as "createdBy", created_at as "createdAt"
       from spec_versions where task_id = $1 order by version`,
      [taskId]
    )
  ).rows;

export interface RunRow {
  readonly id: string;
  readonly taskId: string;
  readonly taskNumber: number;
  readonly taskTitle: string;
  readonly stage: string;
  readonly role: string;
  readonly agentVersion: number;
  readonly status: string;
  /** What the session ran at and why; `null` for runs from before the engine chose per step. */
  readonly model: { readonly id: string; readonly effort: string; readonly reason: string } | null;
  readonly costCents: number | null;
  /** None for a run whose session usage was never read. */
  readonly tokens: RunTokens | null;
  readonly sessionId: string | null;
  readonly result: unknown;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly createdAt: Date;
  readonly eventCount: number;
}

const RUN_COLUMNS = `
  r.id, r.task_id as "taskId", t.number as "taskNumber", t.title as "taskTitle", r.stage,
  r.agent_role as role, r.agent_version as "agentVersion", r.status,
  case when r.model is null then null
    else json_build_object('id', r.model, 'effort', r.effort, 'reason', r.model_reason) end as model,
  r.list_cost_cents as "costCents", r.external_id as "sessionId", r.result,
  case when r.input_tokens is not null then json_build_object(
    'input', r.input_tokens, 'output', r.output_tokens,
    'cacheRead', r.cache_read_tokens, 'cacheWrite', r.cache_write_tokens
  ) end as tokens,
  r.started_at as "startedAt", r.finished_at as "finishedAt", r.created_at as "createdAt",
  (select count(*) from run_events e where e.run_id = r.id)::int as "eventCount"`;

export const listTaskRuns = async (db: Queryable, taskId: string): Promise<RunRow[]> =>
  (
    await db.query<RunRow>(
      `select ${RUN_COLUMNS} from runs r join tasks t on t.id = r.task_id
       where r.task_id = $1 order by r.created_at`,
      [taskId]
    )
  ).rows;

/** Recent runs across a project, running ones first: the workshop's live activity. */
export const listProjectRuns = async (
  db: Queryable,
  projectId: string,
  limit: number
): Promise<RunRow[]> =>
  (
    await db.query<RunRow>(
      `select ${RUN_COLUMNS} from runs r join tasks t on t.id = r.task_id
       where t.project_id = $1
       order by (r.status ${RUN_IS_ACTIVE}) desc, r.created_at desc
       limit $2`,
      [projectId, limit]
    )
  ).rows;

export const loadRun = async (
  db: Queryable,
  runId: string
): Promise<(RunRow & { projectId: string }) | null> =>
  (
    await db.query<RunRow & { projectId: string }>(
      `select ${RUN_COLUMNS}, t.project_id as "projectId" from runs r join tasks t on t.id = r.task_id
       where r.id = $1`,
      [runId]
    )
  ).rows[0] ?? null;

export interface RunEventRow {
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: Date;
}

export const listRunEvents = async (
  db: Queryable,
  runId: string,
  afterId: number,
  limit: number
): Promise<RunEventRow[]> =>
  (
    await db.query<RunEventRow>(
      `select id::text, type, payload, created_at as "createdAt"
       from run_events e where e.run_id = $1 and e.id > $2 order by e.id limit $3`,
      [runId, afterId, limit]
    )
  ).rows;

export const memberNames = async (
  db: Queryable,
  workspaceId: string
): Promise<Map<string, string>> =>
  new Map(
    (
      await db.query<{ id: string; name: string }>(
        'select id, display_name as name from members where workspace_id = $1',
        [workspaceId]
      )
    ).rows.map((row) => [row.id, row.name])
  );

/** Where a notification belongs, so it reaches only the boards that show it. */
export const locateTask = async (
  db: Queryable,
  taskId: string
): Promise<{ projectId: string; number: number } | null> =>
  (
    await db.query<{ projectId: string; number: number }>(
      'select project_id as "projectId", number from tasks where id = $1',
      [taskId]
    )
  ).rows[0] ?? null;

export const locateRun = async (
  db: Queryable,
  runId: string
): Promise<{ projectId: string; number: number } | null> =>
  (
    await db.query<{ projectId: string; number: number }>(
      `select t.project_id as "projectId", t.number from runs r join tasks t on t.id = r.task_id
       where r.id = $1`,
      [runId]
    )
  ).rows[0] ?? null;

/** Members of a project with their names, for agents that must name people. */
export const listProjectMemberProfiles = async (db: Queryable, projectId: string) =>
  (
    await db.query<{ id: string; name: string; role: string; domains: string[] }>(
      `select m.id, m.display_name as name, r.role, r.domains
       from project_roles r join members m on m.id = r.member_id
       where r.project_id = $1 order by m.display_name`,
      [projectId]
    )
  ).rows;

/** The paths and size of the task's latest push, as the engine read them from GitHub. */
export const latestPush = async (
  db: Queryable,
  taskId: string
): Promise<{ changedPaths: string[]; diffLines: number } | null> =>
  (
    await db.query<{ changedPaths: string[]; diffLines: number }>(
      `select payload->'changedPaths' as "changedPaths", (payload->>'diffLines')::int as "diffLines"
       from task_events where task_id = $1 and type = 'pushed' order by id desc limit 1`,
      [taskId]
    )
  ).rows[0] ?? null;

/** The changed paths of the task's latest push, as the engine read them from GitHub. */
export const latestPushedPaths = async (db: Queryable, taskId: string): Promise<string[]> =>
  (await latestPush(db, taskId))?.changedPaths ?? [];
