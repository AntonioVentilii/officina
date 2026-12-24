import {
  buildRoleFor,
  ENGINE,
  humanBuildReason,
  nextAgentRoles,
  parentCloses,
  parseProjectConfig,
  ruledSpecPlan,
  type Task
} from '@officina/core';
import {
  applyCommand,
  buildLinksOf,
  countOpenAgentWork,
  listActiveTaskIds,
  listOpenParents,
  listProjectMembers,
  listTasksAwaitingLearning,
  listTasksAwaitingRewrite,
  loadProjectConfig,
  loadTaskContext,
  type StoredTaskContext
} from '@officina/db';
import { isRunnerRole, type RunnerRole } from '@officina/runner';
import type { Pool, PoolClient } from 'pg';
import { eachTaskOnItsOwn, type TaskFailure } from './each-task';
import { heldForSpend } from './spend';
import { runAgentStep, type EngineDependencies, type StepResult } from './step';

export interface DueStep {
  readonly taskId: string;
  readonly role: RunnerRole;
}

export interface TickReport {
  readonly dispatched: readonly string[];
  readonly steps: readonly (DueStep & {
    readonly result: StepResult | { readonly status: 'error'; readonly message: string };
  })[];
  /** The tasks whose due steps could not be worked out. */
  readonly failures: readonly TaskFailure[];
}

/**
 * Closes every open parent whose sub-tasks are all closed with at least one merged
 * (`parentCloses`), read again under the parent's lock. One that no longer closes is skipped, as
 * a refused dispatch is.
 */
const closeMergedParents = async (pool: Pool, projectId: string): Promise<TaskFailure[]> =>
  eachTaskOnItsOwn(await listOpenParents(pool, projectId), async (parent) => {
    if (!parentCloses(parent.subtasks)) return;
    const merged = parent.subtasks.filter((task) => task.stage === 'done');
    await applyCommand(pool, {
      taskId: parent.id,
      command: { type: 'close_parent', subtasks: merged.map((task) => task.number) },
      actor: ENGINE,
      guard: async (_task, client) => parentCloses((await buildLinksOf(client, parent.id)).subtasks)
    });
  });

/** The rule's plan for a task with the project's config and members as `db` reads them now. */
const ruledPlanIn = async (db: Pool | PoolClient, projectId: string, task: Task) => {
  const config = parseProjectConfig(await loadProjectConfig(db, projectId));
  return config.ok
    ? ruledSpecPlan(config.config, task, await listProjectMembers(db, projectId))
    : null;
};

/**
 * Plans a spec by rule when no chooser could change the plan (`ruledSpecPlan`), so no chooser
 * session is paid for it. Under the task's lock the rule is read again, from the config and the
 * members the command is decided with, and must give the same plan. The task as planned, or
 * `null` when the chooser still decides.
 */
const planByRule = async (
  pool: Pool,
  taskId: string,
  context: StoredTaskContext
): Promise<Task | null> => {
  if (!nextAgentRoles(context.task).includes('chooser')) return null;
  const plan = await ruledPlanIn(pool, context.projectId, context.task);
  if (!plan) return null;
  const result = await applyCommand(pool, {
    taskId,
    command: { type: 'plan_approval', userVisible: context.task.userVisible, plan },
    actor: ENGINE,
    guard: async (task, client) =>
      Bun.deepEquals(await ruledPlanIn(client, context.projectId, task), plan)
  });
  return result.ok ? result.task : null;
};

/** Hands a ready task to the builder agent within its lane's limit; the task as dispatched, or `null`. */
const dispatchReady = async (
  pool: Pool,
  taskId: string,
  { task, projectId, rawConfig }: StoredTaskContext
): Promise<Task | null> => {
  if (!task.lane || task.blocked || task.paused) return null;
  const config = parseProjectConfig(rawConfig);
  // A task a person must build waits for a maintainer to claim it.
  if (!config.ok || humanBuildReason(config.config, task) !== null) return null;
  if (await heldForSpend(pool, taskId)) return null;
  const result = await applyCommand(pool, {
    taskId,
    command: {
      type: 'dispatch',
      assignee: { kind: 'agent', role: buildRoleFor(task.kind) },
      openInLane: await countOpenAgentWork(pool, projectId, task.lane)
    },
    actor: ENGINE
  });
  return result.ok ? result.task : null;
};

/** The roles due on a task past dispatch, once a spec a rule settles is planned. */
const rolesDue = async (
  pool: Pool,
  taskId: string,
  context: StoredTaskContext
): Promise<readonly string[]> => {
  // A plan made by rule runs no session, so it needs no spend allowance.
  const roles = nextAgentRoles((await planByRule(pool, taskId, context)) ?? context.task);
  // A task whose runs spent its budget starts none until a maintainer lets them go on.
  return roles.length > 0 && (await heldForSpend(pool, taskId)) ? [] : roles;
};

/** The done tasks to look back at, and those with a learning whose edit waits to be rewritten. */
const learnerDue = async (pool: Pool, projectId: string): Promise<DueStep[]> => {
  const learning = new Set([
    ...(await listTasksAwaitingLearning(pool, projectId)),
    ...(await listTasksAwaitingRewrite(pool, projectId))
  ]);
  return [...learning].map((taskId) => ({ taskId, role: 'learner' }));
};

/**
 * Closes parents whose sub-tasks have merged, then hands ready tasks to the builder agent within
 * lane limits, plans the specs a rule settles, and lists every agent step now due. Starting the
 * steps is left to the caller, so a scheduler can run long sessions without blocking. Each task is
 * taken on its own: one that fails is returned for the log, and the others are still collected.
 */
export const collectDueSteps = async (
  { pool }: Pick<EngineDependencies, 'pool'>,
  projectId: string
): Promise<{ dispatched: string[]; due: DueStep[]; failures: TaskFailure[] }> => {
  const dispatched: string[] = [];
  const due: DueStep[] = [];
  const dueFor = (taskId: string, roles: readonly string[]) =>
    due.push(...roles.filter(isRunnerRole).map((role) => ({ taskId, role })));

  const collect = async (taskId: string) => {
    const context = await loadTaskContext(pool, taskId);
    if (!context) return;
    if (context.task.stage !== 'ready') {
      dueFor(taskId, await rolesDue(pool, taskId, context));
      return;
    }
    const task = await dispatchReady(pool, taskId, context);
    if (!task) return;
    dispatched.push(taskId);
    dueFor(taskId, nextAgentRoles(task));
  };

  const failures = [
    ...(await closeMergedParents(pool, projectId)),
    ...(await eachTaskOnItsOwn(await listActiveTaskIds(pool, projectId), collect))
  ];
  due.push(...(await learnerDue(pool, projectId)));
  return { dispatched, due, failures };
};

/**
 * One complete pass over a project: collects due steps and runs them all to completion. Concurrent
 * passes are safe because runs are claimed in the database.
 */
export const tick = async (deps: EngineDependencies, projectId: string): Promise<TickReport> => {
  const { dispatched, due, failures } = await collectDueSteps(deps, projectId);
  const settled = await Promise.allSettled(
    due.map(({ taskId, role }) => runAgentStep(deps, taskId, role))
  );
  return {
    dispatched,
    failures,
    steps: settled.map((outcome, index) => ({
      ...due[index]!,
      result:
        outcome.status === 'fulfilled'
          ? outcome.value
          : { status: 'error' as const, message: (outcome.reason as Error).message }
    }))
  };
};
