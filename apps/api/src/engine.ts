import {
  failOrphanedRuns,
  failPausedRuns,
  failStaleRuns,
  failTakenOverRuns,
  listSchedulableProjectIds,
  type StoppedRun
} from '@officina/db';
import {
  createLiveRuns,
  guardOrphanedBuilds,
  runAgentStep,
  type EngineDependencies,
  type LiveRuns,
  type OnBehalf
} from '@officina/engine';
import type { GitHubClient } from '@officina/github';
import {
  SESSION_DEADLINE_MS,
  createAnthropicClient,
  createSdkPort,
  resolveTiers,
  type AnthropicAuth,
  type ManagedAgentsPort,
  type ModelResolver,
  type RunnerRole
} from '@officina/runner';
import type { Pool } from 'pg';
import { createDeliveryCatchUp } from './catch-up';
import type { Log } from './log';
import { passProject } from './project-pass';
import { purgeStaleRows } from './purge';
import { collectEachProject, startScheduler, type Scheduler } from './scheduler';
import { setupAgents } from './setup';

const PURGE_INTERVAL_MS = 60 * 60 * 1000;

/** How often the scheduler asks GitHub to redeliver the webhook deliveries Officina missed. */
const REDELIVERY_INTERVAL_MS = 60 * 1000;

/** Well past a session's own deadline, so only a run its step no longer looks after is failed. */
const STALE_RUN_MS = 2 * SESSION_DEADLINE_MS;

/** Interrupts the sessions of runs failed outside their step, best-effort: the run is failed already. */
const interruptSessions = async (
  agents: ManagedAgentsPort,
  runs: readonly { id: string; externalId: string | null }[],
  log: Log,
  message: string
) => {
  for (const run of runs) {
    log(message, run);
    if (run.externalId) {
      await agents.send(run.externalId, [{ type: 'user.interrupt' }]).catch(() => {});
    }
  }
};

export const createAgentsPort = (
  auth: AnthropicAuth,
  onRefreshError?: (error: unknown) => void
): ManagedAgentsPort => createSdkPort(createAnthropicClient(auth, onRefreshError));

/**
 * One sweep of the redelivery catch-up, logged; a failed sweep is logged, never thrown. Nothing is
 * logged when a sweep was already running: that one reports its own result.
 */
const redeliverMissedDeliveries = async (
  catchUp: ReturnType<typeof createDeliveryCatchUp>,
  log: Log
) => {
  try {
    const swept = await catchUp.sweep();
    if (!swept) return;
    for (const delivery of swept.requested) log('webhook redelivery requested', delivery);
    for (const failure of swept.failures) log('webhook redelivery failed', failure);
  } catch (error) {
    log('webhook redelivery failed', { error: (error as Error).message });
  }
};

/** The engine once started: the scheduler, and the live runs a shutdown stops first. */
export interface RunningEngine {
  readonly scheduler: Scheduler;
  readonly liveRuns: LiveRuns;
}

/**
 * Starts the engine inside this process. Runs orphaned by a previous process are failed first, and
 * their sessions interrupted best-effort, so their steps can run again; a build among them, or any
 * other whose refs were never checked, whose refs outside its branch moved blocks its task. With a prompts directory, the role agents are
 * synced first, so a new Opus release or a merged prompt change takes effect on the next boot. The
 * live runs are what a shutdown stops before the process exits.
 */
export const startEngine = async (input: {
  pool: Pool;
  github: GitHubClient;
  agents: ManagedAgentsPort;
  models: ModelResolver;
  intervalMs: number;
  publicUrl: string;
  promptsDir?: string;
  onBehalf?: OnBehalf | undefined;
  log: Log;
}): Promise<RunningEngine> => {
  const liveRuns = createLiveRuns({ agents: input.agents, github: input.github });
  const deps: EngineDependencies = {
    pool: input.pool,
    github: input.github,
    agents: input.agents,
    models: input.models,
    publicUrl: input.publicUrl,
    promptsDir: input.promptsDir,
    liveRuns
  };

  const orphaned = await failOrphanedRuns(input.pool);
  await interruptSessions(input.agents, orphaned, input.log, 'orphaned run failed');
  // After the sessions are stopped, so what the builders pushed until then is all in the refs.
  const moved = await guardOrphanedBuilds(deps);
  for (const run of moved) input.log('orphaned build blocked', run);

  if (input.promptsDir) {
    // A failed sync must not keep the board down: the versions recorded last time still run.
    try {
      const models = await resolveTiers(input.models);
      const { changed } = await setupAgents(input.pool, input.agents, input.promptsDir, models);
      input.log('agents synced', { models, changed });
    } catch (error) {
      input.log('agent sync failed, keeping the recorded versions', {
        error: (error as Error).message
      });
    }
  }

  /** Fails runs outside their step and interrupts their sessions; a failure is logged, never thrown. */
  const stopRuns = async (
    fail: () => Promise<readonly StoppedRun[]>,
    stopped: string,
    failed: string
  ) => {
    const runs = await fail().catch((error: unknown) => {
      input.log(failed, { error: (error as Error).message });
      return [];
    });
    await interruptSessions(input.agents, runs, input.log, stopped);
  };

  let lastPurge = 0;
  const deliveryCatchUp = createDeliveryCatchUp(input.github, Date.now);
  let lastRedelivery = 0;
  const scheduler = startScheduler({
    intervalMs: input.intervalMs,
    // Every sub-step of a pass catches its own errors, so a rate limit never fails the pass: the
    // App client remembers when it resets, and no pass calls GitHub again before then.
    resumeAt: input.github.rateLimitedUntil,
    log: input.log,
    collect: async () => {
      // Hourly is plenty: expired rows are already refused, they only take up space.
      if (Date.now() - lastPurge >= PURGE_INTERVAL_MS) {
        lastPurge = Date.now();
        await purgeStaleRows(input.pool, input.log);
      }
      // The first pass covers any downtime GitHub can still redeliver; the server already listens.
      // Not awaited: each request may take GitHub's whole timeout, and a backlog of them would
      // hold every project's work; the catch-up runs one sweep at a time.
      if (Date.now() - lastRedelivery >= REDELIVERY_INTERVAL_MS) {
        lastRedelivery = Date.now();
        void redeliverMissedDeliveries(deliveryCatchUp, input.log);
      }
      // A member who takes a build over, or a pause, stops the agent's session, which would only
      // spend now; before the due steps, so a task resumed since can be given to its role again.
      await stopRuns(
        () => failTakenOverRuns(input.pool),
        'taken over run stopped',
        'taken over run stop failed'
      );
      await stopRuns(
        () => failPausedRuns(input.pool),
        'paused run stopped',
        'paused run stop failed'
      );
      await stopRuns(
        () => failStaleRuns(input.pool, STALE_RUN_MS),
        'stale run failed',
        'stale run check failed'
      );
      return collectEachProject(
        await listSchedulableProjectIds(input.pool),
        (projectId) => passProject(input, projectId),
        input.log
      );
    },
    runStep: (work) => runAgentStep(deps, work.taskId, work.role as RunnerRole)
  });
  return { scheduler, liveRuns };
};
