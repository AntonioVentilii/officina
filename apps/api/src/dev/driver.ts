import { ENGINE, REVIEWER_ROLES, isGate, type Actor, type Command } from '@officina/core';
import {
  appendRunEvent,
  applyCommand,
  backdateDemoRunStart,
  createTask,
  finishRun,
  linkPullRequest,
  recordRunModel,
  saveSpecVersion,
  setDemoRunDuration,
  startRun
} from '@officina/db';
import { PINNED_MODELS, ROLE_MODELS, RUNNER, isRunnerRole } from '@officina/runner';
import type { Pool } from 'pg';
import { CHECKLIST, SCRIPT, planFor, spec, text } from './fixtures';

export interface Demo {
  readonly pool: Pool;
  readonly projectId: string;
  readonly owner: Actor;
  readonly giulia: Actor;
  readonly marco: Actor;
}

export const memberIdOf = (actor: Actor): string => (actor.kind === 'member' ? actor.memberId : '');

export const agent = (role: string): Actor => ({ kind: 'agent', role, version: 3 }) as Actor;

export const apply = async (demo: Demo, taskId: string, command: Command, actor: Actor) => {
  const result = await applyCommand(demo.pool, { taskId, command, actor });
  if (!result.ok) throw new Error(`${command.type}: ${result.error}`);
  return result.task;
};

/**
 * What a demo session used, in the proportions of a real build: each cent of list cost is about
 * 130 output tokens, 24,000 cache reads and 480 cache writes.
 */
const demoUsage = (costCents: number) => ({
  costCents,
  tokens: {
    input: 40,
    output: costCents * 130,
    cacheRead: costCents * 24_000,
    cacheWrite: costCents * 480
  }
});

/** Plays one agent run on a demo task, from its start to its result unless it is left running. */
export const run = async (
  demo: Demo,
  options: {
    readonly taskId: string;
    readonly stage: string;
    readonly role: string;
    readonly events?: number;
    readonly result?: unknown;
    readonly cost?: number;
    readonly running?: boolean;
  }
) => {
  const { taskId, stage, role } = options;
  const claim = await startRun(demo.pool, {
    taskId,
    stage,
    role,
    agentVersion: 3,
    runner: RUNNER
  });
  if (!claim.ok) throw new Error('run not started');
  if (isRunnerRole(role)) {
    const { tier, effort } = ROLE_MODELS[role];
    await recordRunModel(demo.pool, claim.runId, {
      model: PINNED_MODELS[tier],
      effort,
      reason: 'role default'
    });
  }
  await backdateDemoRunStart(demo.pool, claim.runId, `sesn_demo_${claim.runId.slice(0, 8)}`);
  await appendRunEvent(
    demo.pool,
    claim.runId,
    'user.message',
    text(`# Officina task, role: ${role}\n\nRead AGENTS.md first...`)
  );
  for (const [type, payload] of SCRIPT.slice(0, options.events ?? SCRIPT.length)) {
    await appendRunEvent(demo.pool, claim.runId, type, payload);
  }
  if (options.running) return claim.runId;
  await appendRunEvent(demo.pool, claim.runId, 'agent.custom_tool_use', {
    name: 'submit_result',
    input: { result: options.result ?? { outcome: 'done' } }
  });
  await finishRun(demo.pool, claim.runId, {
    status: 'succeeded',
    usage: demoUsage(options.cost ?? 60),
    result: options.result ?? {}
  });
  await setDemoRunDuration(demo.pool, claim.runId);
  return claim.runId;
};

/** Opens a demo task and returns the steps that move it on, each as its agent or people would. */
export const seed = async (
  demo: Demo,
  input: { title: string; request: string; by: Actor; paths: string[] }
) => {
  const { task } = await createTask(demo.pool, {
    projectId: demo.projectId,
    title: input.title,
    requesterId: memberIdOf(input.by),
    request: input.request
  });
  await apply(demo, task.id, { type: 'submit_request' }, input.by);
  const plan = planFor(input.paths, memberIdOf(demo.giulia));
  return {
    id: task.id,
    accept: () => apply(demo, task.id, { type: 'accept' }, demo.owner),
    spec: async (running = false, planned = true) => {
      if (running)
        return run(demo, {
          taskId: task.id,
          stage: 'speccing',
          role: 'spec',
          events: 6,
          running: true
        });
      await run(demo, {
        taskId: task.id,
        stage: 'speccing',
        role: 'spec',
        cost: 84,
        result: { outcome: 'specced' }
      });
      const next = await apply(
        demo,
        task.id,
        { type: 'post_spec', predictedPaths: input.paths, userVisible: true },
        agent('spec')
      );
      await saveSpecVersion(demo.pool, {
        taskId: task.id,
        version: next.specVersion,
        body: spec(input.title, input.request),
        createdBy: agent('spec'),
        predictedPaths: input.paths
      });
      if (!planned)
        return run(demo, {
          taskId: task.id,
          stage: 'spec_review',
          role: 'chooser',
          events: 5,
          running: true
        });
      await run(demo, {
        taskId: task.id,
        stage: 'spec_review',
        role: 'chooser',
        cost: 22,
        result: { outcome: 'planned' }
      });
      await apply(
        demo,
        task.id,
        { type: 'plan_approval', userVisible: true, plan },
        agent('chooser')
      );
    },
    // Approves as each listed person in turn until the gate opens, whatever the plan required.
    approve: async (actors: Actor[]) => {
      for (const actor of [...actors, demo.owner, demo.giulia]) {
        const before = await apply(demo, task.id, { type: 'approve' }, actor);
        if (!isGate(before.stage)) return;
      }
    },
    build: async (running = false) => {
      await apply(
        demo,
        task.id,
        {
          type: 'dispatch',
          assignee: { kind: 'agent', role: 'builder' },
          openInLane: 0
        },
        ENGINE
      );
      if (running)
        return run(demo, {
          taskId: task.id,
          stage: 'building',
          role: 'builder',
          events: 9,
          running: true
        });
      await run(demo, {
        taskId: task.id,
        stage: 'building',
        role: 'builder',
        cost: 212,
        result: { outcome: 'pushed' }
      });
      await apply(
        demo,
        task.id,
        {
          type: 'push',
          headSha: 'cbefa7769acd0115833fa190d22ab6d92c4ff612',
          changedPaths: input.paths,
          addedPaths: [],
          catalogPages: {},
          diffLines: 48
        },
        agent('builder')
      );
      await linkPullRequest(demo.pool, task.id, 1300 + Math.floor(Math.random() * 60));
    },
    review: async (running = false) => {
      // The reviewers take turns, so a review in progress is the spec reviewer's.
      if (running)
        return run(demo, {
          taskId: task.id,
          stage: 'reviewing',
          role: 'reviewer_spec',
          events: 4,
          running: true
        });
      const summary = 'Matches the spec; checks pass.';
      for (const role of REVIEWER_ROLES) {
        await run(demo, {
          taskId: task.id,
          stage: 'reviewing',
          role,
          cost: 95,
          result: { outcome: 'approve', summary }
        });
        await apply(
          demo,
          task.id,
          { type: 'review', verdict: 'approve', notes: summary },
          agent(role)
        );
      }
    },
    choose: async () => {
      await run(demo, {
        taskId: task.id,
        stage: 'choosing',
        role: 'chooser',
        cost: 41,
        result: CHECKLIST
      });
      await apply(demo, task.id, { type: 'choose', userVisible: true, plan }, agent('chooser'));
    }
  };
};
